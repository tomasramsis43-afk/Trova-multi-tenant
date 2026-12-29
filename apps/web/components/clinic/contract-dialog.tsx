'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatAmount } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { latin } from '../inventory/common';
import { errorText, grid, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import {
  CLN,
  type ClinicTest,
  type Contract,
  type Doctor,
  type Insurer,
  type KindRate,
  type NamedPrice,
  type Procedure,
  type ServiceKind,
} from './data';

const KINDS: Record<ServiceKind, string> = {
  visit: 'الكشف',
  lab: 'التحاليل',
  imaging: 'الأشعة',
  service: 'الخدمات العلاجية',
  operation: 'العمليات الجراحية',
  room: 'ليالي الإقامة',
  supply: 'المستلزمات',
};
const TARGETS = { test: 'تحليل أو أشعة أو خدمة', procedure: 'عملية جراحية', doctor: 'كشف طبيب' };
type Target = keyof typeof TARGETS;

const isPercent = (v: string) => /^\d{1,3}(\.\d{1,2})?$/.test(v) && Number(v) <= 100;
const isCopay = (v: string) => v === '' || /^(100|\d{1,2})$/.test(v);
const isMoney = (v: string) => v === '' || /^\d{1,12}(\.\d{1,3})?$/.test(v);

/** One insurer's contract: the kinds of service, then the services named one by one. */
export function ContractDialog({ insurer, onClose }: { insurer: Insurer; onClose: () => void }) {
  const contract = useLoad(
    () => api<Contract>(`${CLN}/insurers/${insurer.id}/contract`),
    insurer.id,
    CLINIC_ERRORS,
  );
  return (
    <Dialog
      wide
      title={`${tr('العقد')} · ${insurer.name}`}
      onClose={onClose}
      footer={
        <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
          {tr('إغلاق')}
        </button>
      }
    >
      {!contract.data ? (
        <Pending error={contract.error} retry={contract.reload} />
      ) : (
        <>
          <Rates insurerId={insurer.id} saved={contract.data.rates} />
          <Named insurerId={insurer.id} prices={contract.data.prices} changed={contract.reload} />
        </>
      )}
    </Dialog>
  );
}

interface Row {
  discount: string;
  covered: boolean;
  copay: string;
  approval: boolean;
}

function Rates({ insurerId, saved }: { insurerId: string; saved: KindRate[] }) {
  const [rows, setRows] = useState<Record<ServiceKind, Row>>(
    () =>
      Object.fromEntries(
        (Object.keys(KINDS) as ServiceKind[]).map((kind) => {
          const r = saved.find((x) => x.kind === kind);
          return [
            kind,
            {
              discount: r?.discountPercent ?? '0',
              covered: r?.covered ?? true,
              copay: r?.copayPercent?.toString() ?? '',
              approval: r?.needsApproval ?? false,
            },
          ];
        }),
      ) as Record<ServiceKind, Row>,
  );
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok = Object.values(rows).every((r) => isPercent(r.discount) && isCopay(r.copay));
  const set = (kind: ServiceKind, patch: Partial<Row>) => {
    setDone(false);
    setRows({ ...rows, [kind]: { ...rows[kind], ...patch } });
  };

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/insurers/${insurerId}/contract`, {
        method: 'PUT',
        body: {
          rates: Object.entries(rows).map(([kind, r]) => ({
            kind,
            discountPercent: r.discount,
            covered: r.covered,
            copayPercent: r.copay === '' ? null : Number(r.copay),
            needsApproval: r.approval,
          })),
        },
      });
      setDone(true);
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
    setBusy(false);
  }

  return (
    <>
      <h3>{tr('حسب نوع الخدمة')}</h3>
      {(Object.keys(KINDS) as ServiceKind[]).map((kind) => (
        <fieldset key={kind} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
          <legend>
            <b>{tr(KINDS[kind])}</b>
          </legend>
          <div style={{ ...grid, gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))' }}>
            <Field
              label={tr('الخصم %')}
              dir="ltr"
              inputMode="decimal"
              value={rows[kind].discount}
              onChange={(e) => set(kind, { discount: latin(e.target.value) })}
            />
            <Field
              label={tr('تحمل المريض % (اختياري)')}
              dir="ltr"
              inputMode="numeric"
              value={rows[kind].copay}
              onChange={(e) => set(kind, { copay: latin(e.target.value) })}
            />
            <label className="t-check">
              <input
                type="checkbox"
                checked={rows[kind].covered}
                onChange={(e) => set(kind, { covered: e.target.checked })}
              />
              {tr('مغطى')}
            </label>
            {kind === 'supply' ? null : (
              <label className="t-check">
                <input
                  type="checkbox"
                  checked={rows[kind].approval}
                  onChange={(e) => set(kind, { approval: e.target.checked })}
                />
                {tr('يحتاج إلى موافقة')}
              </label>
            )}
          </div>
        </fieldset>
      ))}
      {error ? <Alert tone="bad" title={error} /> : null}
      {done ? <Alert tone="info" title={tr('تم الحفظ')} /> : null}
      <button
        type="button"
        className="t-btn t-btn-primary"
        disabled={busy || !ok}
        onClick={() => void save()}
      >
        {tr('حفظ أسعار الأنواع')}
      </button>
    </>
  );
}

const targetOf = (p: NamedPrice) =>
  p.testId
    ? { testId: p.testId }
    : p.procedureId
      ? { procedureId: p.procedureId }
      : { providerId: p.providerId! };

function Named({
  insurerId,
  prices,
  changed,
}: {
  insurerId: string;
  prices: NamedPrice[];
  changed: () => void;
}) {
  const [type, setType] = useState<Target>('test');
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<{ name: string; target: object } | null>(null);
  const [price, setPrice] = useState('');
  const [excluded, setExcluded] = useState(false);
  const [approval, setApproval] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const options = useLoad(
    async () => {
      if (type === 'test') {
        const list = await api<ClinicTest[]>(`${CLN}/tests`);
        return list.map((t) => ({ name: t.name, target: { testId: t.id } }));
      }
      if (type === 'procedure') {
        const list = await api<Procedure[]>(`${CLN}/procedures`);
        return list.map((p) => ({ name: p.name, target: { procedureId: p.id } }));
      }
      const list = await api<Doctor[]>(`${CLN}/doctors`);
      return list.map((d) => ({ name: d.name, target: { providerId: d.id } }));
    },
    type,
    CLINIC_ERRORS,
  );
  const found = search.trim()
    ? (options.data ?? [])
        .filter((o) => o.name.toLowerCase().includes(search.trim().toLowerCase()))
        .slice(0, 8)
    : [];

  async function send(path: string, method: 'PUT' | 'DELETE', body?: object) {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/insurers/${insurerId}/${path}`, { method, body });
      setPicked(null);
      setSearch('');
      changed();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
    setBusy(false);
  }

  return (
    <>
      <h3>{tr('خدمات بأسعار خاصة')}</h3>
      {error ? <Alert tone="bad" title={error} /> : null}
      {prices.map((p) => (
        <div key={p.id} className="t-row" style={{ flexWrap: 'wrap' }}>
          <span>
            <b>{p.name}</b> ·{' '}
            {!p.covered ? (
              tr('غير مغطى')
            ) : p.price !== null ? (
              <bdi>{formatAmount(p.price, 2)}</bdi>
            ) : (
              tr('حسب خصم النوع')
            )}
            {p.needsApproval ? ` · ${tr('يحتاج إلى موافقة')}` : ''}
          </span>
          <button
            type="button"
            className="t-btn t-btn-ghost t-push"
            onClick={() => {
              setPicked({ name: p.name, target: targetOf(p) });
              setPrice(p.price ?? '');
              setExcluded(!p.covered);
              setApproval(p.needsApproval);
            }}
          >
            {tr('تعديل')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-ghost"
            disabled={busy}
            onClick={() => void send(`prices/${p.id}`, 'DELETE')}
          >
            {tr('حذف')}
          </button>
        </div>
      ))}
      <div style={grid}>
        <SelectField
          label={tr('نوع الخدمة')}
          value={type}
          onChange={(e) => {
            setType(e.target.value as Target);
            setPicked(null);
          }}
        >
          {Object.entries(TARGETS).map(([k, v]) => (
            <option key={k} value={k}>
              {tr(v)}
            </option>
          ))}
        </SelectField>
        <Field
          label={tr('بحث بالاسم')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      {found.map((o, i) => (
        <button
          key={i}
          type="button"
          className="t-btn t-btn-ghost"
          onClick={() => {
            // One already in the contract opens as it is, so that saving does not wipe it.
            const id = Object.values(o.target)[0];
            const old = prices.find((p) => [p.testId, p.procedureId, p.providerId].includes(id!));
            setPicked(o);
            setSearch('');
            setPrice(old?.price ?? '');
            setExcluded(old ? !old.covered : false);
            setApproval(old?.needsApproval ?? false);
          }}
        >
          {o.name}
        </button>
      ))}
      {picked ? (
        <>
          <p>
            <b>{picked.name}</b>
          </p>
          <Field
            label={tr('سعر ثابت (اختياري)')}
            hint={
              'providerId' in picked.target
                ? tr('شامل الضريبة. للكشف الكامل فقط: المراجعة بمبلغ أقل وكشف الطوارئ بخصم النوع.')
                : tr('شامل الضريبة')
            }
            dir="ltr"
            inputMode="decimal"
            disabled={excluded}
            value={price}
            onChange={(e) => setPrice(latin(e.target.value))}
          />
          <label className="t-check">
            <input
              type="checkbox"
              checked={excluded}
              onChange={(e) => setExcluded(e.target.checked)}
            />
            {tr('غير مغطى')}
          </label>
          <label className="t-check">
            <input
              type="checkbox"
              checked={approval}
              onChange={(e) => setApproval(e.target.checked)}
            />
            {tr('يحتاج إلى موافقة')}
          </label>
          <button
            type="button"
            className="t-btn t-btn-secondary"
            disabled={busy || !isMoney(price)}
            onClick={() =>
              void send('prices', 'PUT', {
                ...picked.target,
                price: excluded || !price ? null : price,
                covered: !excluded,
                needsApproval: approval,
              })
            }
          >
            {tr('حفظ الخدمة')}
          </button>
        </>
      ) : null}
    </>
  );
}

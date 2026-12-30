'use client';

import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { formatAmount } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { today } from '../../lib/ledger';
import { SCHOOL_ERRORS } from '../../lib/messages/school';
import { canCompany } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { latin } from '../inventory/common';
import { QuickCustomer } from '../journey/quick-customer';
import { DialogButtons, errorText, useLoad } from '../purchases/common';
import { CUSTOMERS, type Customer } from '../sales/data';
import { Alert, Dialog, Field, SelectField } from '../ui';
import {
  SCHOOL,
  words,
  type Group,
  type Options,
  type SiblingDiscount,
  type Student,
  type Teachers,
} from './data';

/** Sends one form; the dialog stays open with the reason when the server says no. */
export function useSave(onSaved: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onSaved();
    } catch (err) {
      setError(errorText(err, SCHOOL_ERRORS));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, save };
}

const isMoney = (v: string) => /^\d{1,12}(\.\d{1,4})?$/.test(v);

export function GroupDialog({
  group,
  bus = group?.kind === 'bus',
  branches,
  onClose,
  onSaved,
}: {
  group?: Group;
  /** A transport route instead of a class. */
  bus?: boolean;
  branches: { id: string; nameAr: string }[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { access } = useSession();
  const w = words(access.company.sector);
  const [name, setName] = useState(group?.name ?? '');
  const [level, setLevel] = useState(group?.level ?? '');
  const [teacherId, setTeacher] = useState(group?.teacherId ?? '');
  const [driver, setDriver] = useState(group?.kind === 'bus' ? (group.teacher ?? '') : '');
  const [driverPhone, setPhone] = useState(group?.driverPhone ?? '');
  const [plate, setPlate] = useState(group?.plate ?? '');
  const staff = useLoad(() => api<Teachers>(`${SCHOOL}/teachers`), '', SCHOOL_ERRORS);
  const [fee, setFee] = useState(group?.fee ?? '');
  const [startsOn, setStarts] = useState(group?.startsOn ?? today());
  const [endsOn, setEnds] = useState(group?.endsOn ?? '');
  const [capacity, setCapacity] = useState(group?.capacity ? String(group.capacity) : '');
  const [branchId, setBranch] = useState(group?.branchId ?? branches[0]?.id ?? '');
  const [active, setActive] = useState(group?.isActive ?? true);
  const { busy, error, save } = useSave(onSaved);
  const price = latin(fee);
  const seats = latin(capacity);
  const valid =
    name.trim() !== '' &&
    branchId !== '' &&
    isMoney(price) &&
    startsOn !== '' &&
    (endsOn === '' || endsOn >= startsOn) &&
    /^([1-9]\d{0,3})?$/.test(seats);

  const submit = () =>
    save(() => {
      const body = {
        name: name.trim(),
        ...(bus
          ? {
              teacher: driver.trim() || null,
              driverPhone: latin(driverPhone).trim() || null,
              plate: plate.trim() || null,
            }
          : {
              level: level.trim() || null,
              teacherId: teacherId || null,
              // A name typed before there were teacher records is replaced once a teacher is chosen.
              ...(teacherId ? { teacher: null } : {}),
            }),
        fee: price,
        startsOn,
        endsOn: endsOn || null,
        capacity: seats ? Number(seats) : null,
      };
      return api(group ? `${SCHOOL}/groups/${group.id}` : `${SCHOOL}/groups`, {
        method: group ? 'PATCH' : 'POST',
        body: group
          ? { ...body, isActive: active }
          : { ...body, branchId, kind: bus ? 'bus' : 'class' },
      });
    });

  return (
    <Dialog
      title={group ? tr('تعديل') : bus ? tr('خط جديد') : tr(w.newGroup)}
      onClose={onClose}
      footer={
        <DialogButtons onClose={onClose} onSave={() => void submit()} disabled={busy || !valid} />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={bus ? tr('اسم الخط') : tr(w.groupName)}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      {bus ? (
        <>
          <Field
            label={tr('اسم السائق')}
            value={driver}
            onChange={(e) => setDriver(e.target.value)}
          />
          <Field
            label={tr('جوال السائق')}
            inputMode="tel"
            value={driverPhone}
            onChange={(e) => setPhone(e.target.value)}
          />
          <Field
            label={tr('رقم اللوحة')}
            value={plate}
            onChange={(e) => setPlate(e.target.value)}
          />
        </>
      ) : (
        <Field label={tr(w.level)} value={level} onChange={(e) => setLevel(e.target.value)} />
      )}
      {bus ? null : (
        <SelectField
          label={tr(w.classTeacher)}
          value={teacherId}
          onChange={(e) => setTeacher(e.target.value)}
        >
          <option value="">{group?.teacher && !group.teacherId ? group.teacher : '—'}</option>
          {(staff.data?.teachers ?? [])
            .filter((t) => t.isActive || t.id === group?.teacherId)
            .map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
        </SelectField>
      )}
      <Field
        label={tr('الرسوم كاملة شاملة الضريبة')}
        inputMode="decimal"
        value={fee}
        onChange={(e) => setFee(e.target.value)}
      />
      <Field
        label={tr('تاريخ البداية')}
        type="date"
        value={startsOn}
        onChange={(e) => setStarts(e.target.value)}
      />
      <Field
        label={tr('تاريخ النهاية (اختياري)')}
        type="date"
        value={endsOn}
        onChange={(e) => setEnds(e.target.value)}
      />
      <Field
        label={bus ? tr('عدد المقاعد (اختياري)') : tr('أقصى عدد (اختياري)')}
        inputMode="numeric"
        value={capacity}
        onChange={(e) => setCapacity(e.target.value)}
      />
      {!group && branches.length > 1 ? (
        <SelectField
          label={tr('الفرع')}
          value={branchId}
          onChange={(e) => setBranch(e.target.value)}
        >
          {branches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.nameAr}
            </option>
          ))}
        </SelectField>
      ) : null}
      {group ? (
        <label className="t-check">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          {tr('مفعّل', undefined, 'group')}
        </label>
      ) : null}
    </Dialog>
  );
}

const matches = (c: Customer, q: string) =>
  `${c.nameAr} ${c.nameEn} ${c.code} ${c.phone ?? ''}`
    .toLowerCase()
    .includes(q.trim().toLowerCase());

export function StudentDialog({
  student,
  onClose,
  onSaved,
}: {
  student?: Student;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { access } = useSession();
  const w = words(access.company.sector);
  const [name, setName] = useState(student?.name ?? '');
  const [customerId, setCustomer] = useState(student?.customerId ?? '');
  const [idNumber, setId] = useState(student?.idNumber ?? '');
  const [birthDate, setBirth] = useState(student?.birthDate ?? '');
  const [notes, setNotes] = useState(student?.notes ?? '');
  const [active, setActive] = useState(student?.isActive ?? true);
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState('');
  const [list, setList] = useState<Customer[]>([]);
  const first = useLoad(
    () => api<Customer[]>(`${CUSTOMERS}?limit=200`),
    'customers',
    SCHOOL_ERRORS,
  );
  const all = [...list, ...(first.data ?? []).filter((c) => !list.some((o) => o.id === c.id))];
  const { busy, error, save } = useSave(onSaved);
  const find = (q: string) => {
    setSearch(q);
    if (q.trim().length < 2) return;
    void api<Customer[]>(`${CUSTOMERS}?q=${encodeURIComponent(q.trim())}&limit=50`).then(
      (found) =>
        setList((old) => [...old, ...found.filter((c) => !old.some((o) => o.id === c.id))]),
      () => undefined,
    );
  };
  const valid = name.trim() !== '' && customerId !== '';

  const submit = () =>
    save(() => {
      const body = {
        name: name.trim(),
        customerId,
        idNumber: latin(idNumber).trim() || null,
        birthDate: birthDate || null,
        notes: notes.trim() || null,
      };
      return api(student ? `${SCHOOL}/students/${student.id}` : `${SCHOOL}/students`, {
        method: student ? 'PATCH' : 'POST',
        body: student ? { ...body, isActive: active } : body,
      });
    });

  return (
    <Dialog
      title={student ? tr('تعديل') : tr(w.newStudent)}
      onClose={onClose}
      footer={
        <DialogButtons onClose={onClose} onSave={() => void submit()} disabled={busy || !valid} />
      }
    >
      {error || first.error ? <Alert tone="bad" title={error ?? first.error!} /> : null}
      <Field label={tr('الاسم')} value={name} onChange={(e) => setName(e.target.value)} />
      {adding ? (
        <QuickCustomer
          onCancel={() => setAdding(false)}
          onCreated={(c) => {
            setList([...list, c]);
            setCustomer(c.id);
            setAdding(false);
          }}
        />
      ) : (
        <>
          <Field
            label={tr('بحث بالاسم أو الجوال')}
            value={search}
            onChange={(e) => find(e.target.value)}
          />
          <SelectField
            label={tr(w.payer)}
            value={customerId}
            onChange={(e) => setCustomer(e.target.value)}
          >
            <option value="">{tr('اختر العميل')}</option>
            {all
              .filter((c) => c.isActive && (c.id === customerId || matches(c, search)))
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nameAr} {c.phone ?? ''}
                </option>
              ))}
          </SelectField>
          {canCompany(access, 'sales.customers.manage') ? (
            <button
              type="button"
              className="t-btn t-btn-ghost t-btn-sm"
              onClick={() => setAdding(true)}
            >
              {tr('عميل جديد')}
            </button>
          ) : null}
        </>
      )}
      <Field
        label={tr('رقم الهوية (اختياري)')}
        value={idNumber}
        onChange={(e) => setId(e.target.value)}
      />
      <Field
        label={tr('تاريخ الميلاد (اختياري)')}
        type="date"
        value={birthDate}
        onChange={(e) => setBirth(e.target.value)}
      />
      <Field
        label={tr('ملاحظات (اختياري)')}
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
      />
      {student ? (
        <label className="t-check">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
          {tr('مستمر')}
        </label>
      ) : null}
    </Dialog>
  );
}

export function EnrollDialog({
  group,
  enrolled,
  options,
  onClose,
  onSaved,
}: {
  group: Group;
  /** Who is in the class already. */
  enrolled: Set<string>;
  options: Options;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { access } = useSession();
  const w = words(access.company.sector);
  const [studentId, setStudent] = useState('');
  const bus = group.kind === 'bus';
  const [pickup, setPickup] = useState('');
  const [total, setTotal] = useState(group.fee ?? '');
  const [search, setSearch] = useState('');
  // Asked of the server, so that no one is out of reach however many students there are.
  const q = search.trim();
  const found = useLoad(
    () => api<Student[]>(`${SCHOOL}/students${q ? `?search=${encodeURIComponent(q)}` : ''}`),
    q,
    SCHOOL_ERRORS,
  );
  const students = (found.data ?? []).filter((s) => s.isActive && !enrolled.has(s.id));
  /** What the user typed; null while the field is left to the sibling rule. */
  const [typed, setTyped] = useState<string | null>(null);
  // Filled with the sibling discount when a brother or sister is chosen; still editable.
  const [sibling, setSibling] = useState<SiblingDiscount | null>(null);
  useEffect(() => {
    setSibling(null);
    setTyped(null);
    if (!studentId) return;
    let stop = false;
    void api<SiblingDiscount>(
      `${SCHOOL}/sibling-discount?groupId=${group.id}&studentId=${studentId}`,
    ).then(
      (s) => {
        if (stop || Number(s.discount) <= 0) return;
        setSibling(s);
      },
      () => undefined,
    );
    return () => {
      stop = true;
    };
  }, [group.id, studentId]);
  const [count, setCount] = useState('1');
  const [frequency, setFrequency] = useState(1);
  const [firstDue, setFirst] = useState(today());
  const [taxCodeId, setTax] = useState(options.taxCodes[0]?.id ?? '');
  const { busy, error, save } = useSave(onSaved);
  const full = latin(total);
  // Follows the fee as typed; the server rounds it exactly when it is left to the rule.
  const suggested =
    sibling && isMoney(full)
      ? String(Math.round(Number(full) * Number(sibling.percent) * 100) / 10_000)
      : '';
  const discount = typed ?? suggested;
  const off = latin(discount) || '0';
  const parts = latin(count);
  const net = Number(full) - Number(off);
  const valid =
    studentId !== '' &&
    isMoney(full) &&
    isMoney(off) &&
    net >= 0 &&
    /^([1-9]\d{0,2})$/.test(parts) &&
    firstDue >= today() &&
    taxCodeId !== '';

  return (
    <Dialog
      title={tr(w.enroll)}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('تسجيل')}
          disabled={busy || !valid}
          onSave={() =>
            void save(() =>
              api(`${SCHOOL}/enrollments`, {
                method: 'POST',
                body: {
                  groupId: group.id,
                  studentId,
                  total: full,
                  // Left out, the server applies the sibling rule.
                  ...(typed === null ? {} : { discount: off }),
                  ...(bus && pickup.trim() ? { notes: pickup.trim() } : {}),
                  count: Number(parts),
                  frequencyMonths: frequency,
                  firstDue,
                  taxCodeId,
                },
              }),
            )
          }
        />
      }
    >
      {options.taxCodes.length === 0 ? (
        <Alert tone="bad" title={tr('لا توجد رموز ضريبة. أضفها من إعدادات المبيعات.')} />
      ) : null}
      {error ? <Alert tone="bad" title={error} /> : null}
      {found.error ? <Alert tone="bad" title={found.error} /> : null}
      <Field label={tr('بحث بالاسم')} value={search} onChange={(e) => setSearch(e.target.value)} />
      <SelectField
        label={tr(w.student)}
        value={studentId}
        onChange={(e) => setStudent(e.target.value)}
      >
        <option value="">{tr('اختر')}</option>
        {students.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </SelectField>
      {sibling ? (
        <Alert
          tone="info"
          title={tr('خصم الإخوة {percent}% لوجود {names}', {
            percent: Number(sibling.percent),
            names: sibling.names.join('، '), // i18n-ignore
          })}
        />
      ) : null}
      {bus ? (
        <Field
          label={tr('نقطة الركوب')}
          value={pickup}
          onChange={(e) => setPickup(e.target.value)}
        />
      ) : null}
      <Field
        label={tr('الرسوم شاملة الضريبة')}
        inputMode="decimal"
        value={total}
        onChange={(e) => setTotal(e.target.value)}
      />
      <Field
        label={tr('الخصم (اختياري)')}
        inputMode="decimal"
        value={discount}
        onChange={(e) => setTyped(e.target.value)}
        hint={
          isMoney(full) && net >= 0
            ? tr('المطلوب {amount}', { amount: formatAmount(String(net)) })
            : undefined
        }
      />
      <Field
        label={tr('عدد الأقساط')}
        inputMode="numeric"
        value={count}
        onChange={(e) => setCount(e.target.value)}
      />
      <SelectField
        label={tr('كل')}
        value={String(frequency)}
        onChange={(e) => setFrequency(Number(e.target.value))}
      >
        <option value="1">{tr('شهر')}</option>
        <option value="3">{tr('3 أشهر')}</option>
        <option value="6">{tr('6 أشهر')}</option>
        <option value="12">{tr('سنة')}</option>
      </SelectField>
      <Field
        label={tr('تاريخ أول قسط')}
        type="date"
        min={today()}
        value={firstDue}
        onChange={(e) => setFirst(e.target.value)}
      />
      <SelectField label={tr('الضريبة')} value={taxCodeId} onChange={(e) => setTax(e.target.value)}>
        {options.taxCodes.map((t) => (
          <option key={t.id} value={t.id}>
            {t.nameAr}
          </option>
        ))}
      </SelectField>
    </Dialog>
  );
}

export function CollectDialog({
  title,
  installmentId,
  branchId,
  options,
  open,
  onClose,
  onSaved,
}: {
  title: string;
  installmentId: string;
  branchId: string;
  options: Options;
  open: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const accounts = options.branches.find((b) => b.id === branchId)?.accounts ?? [];
  const [accountId, setAccount] = useState(accounts[0]?.id ?? '');
  const [amount, setAmount] = useState(open);
  // The same key on a retry, so a lost answer never takes the money twice.
  const [requestId] = useState(() => crypto.randomUUID());
  const { busy, error, save } = useSave(onSaved);
  const value = latin(amount);
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !isMoney(value) || Number(value) <= 0 || accountId === ''}
          onSave={() =>
            void save(() =>
              api(`${SCHOOL}/installments/${installmentId}/collect`, {
                method: 'POST',
                body: { requestId, amount: value, accountId },
              }),
            )
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('المبلغ')}
        inputMode="decimal"
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        hint={tr('المتبقي {amount}', { amount: formatAmount(open) })}
      />
      <SelectField
        label={tr('الحساب')}
        value={accountId}
        onChange={(e) => setAccount(e.target.value)}
      >
        {accounts.map((a) => (
          <option key={a.id} value={a.id}>
            {a.code} {a.nameAr}
          </option>
        ))}
      </SelectField>
    </Dialog>
  );
}

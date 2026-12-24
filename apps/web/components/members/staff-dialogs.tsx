'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../../lib/api';
import { messageFor } from '../../lib/errors';
import { nameOf, tr } from '../../lib/i18n';
import { temporaryPassword } from '../../lib/passwords';
import type { BranchView, MemberView, RoleView } from '../../lib/types';
import { Alert, Dialog, Field, SelectField } from '../ui';

/** What the manager hands to the employee, shown once. */
export interface StaffCredentials {
  code: string;
  username: string;
  password: string;
}

function PasswordField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <>
      <Field
        label={tr('كلمة مرور مؤقتة')}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        minLength={10}
        required
        dir="ltr"
        autoComplete="off"
      />
      <button
        type="button"
        className="t-btn t-btn-ghost t-btn-sm"
        style={{ justifySelf: 'start' }}
        onClick={() => onChange(temporaryPassword())}
      >
        {tr('اقتراح كلمة مرور')}
      </button>
    </>
  );
}

export function NewStaffDialog({
  roles,
  branches,
  code,
  onClose,
  onDone,
}: {
  roles: RoleView[];
  /** Null when the branches could not be loaded. */
  branches: BranchView[] | null;
  /** Null until the company picks its sign-in code. */
  code: string | null;
  onClose: () => void;
  onDone: (c: StaffCredentials) => void;
}) {
  // The owner role stays with email accounts, which can be recovered.
  const choices = roles.filter((r) => r.key !== 'owner');
  const [newCode, setNewCode] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState(() => temporaryPassword());
  // Chosen on purpose: the first role in the list is not a safe default.
  const [roleId, setRoleId] = useState('');
  const [branchId, setBranchId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsTwoSteps, setNeedsTwoSteps] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ code: string; username: string }>('/v1/staff-accounts', {
        method: 'POST',
        body: {
          ...(code ? {} : { code: newCode.trim() }),
          username: username.trim(),
          password,
          roleId,
          ...(branchId ? { scopeType: 'branch', scopeId: branchId } : { scopeType: 'tenant' }),
        },
      });
      onDone({ code: r.code, username: r.username, password });
    } catch (err) {
      setNeedsTwoSteps(err instanceof ApiError && err.code === 'MFA_SETUP_REQUIRED');
      setError(messageFor(err));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={tr('موظف جديد باسم مستخدم')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إلغاء')}
          </button>
          <button
            type="submit"
            form="staff-form"
            className="t-btn t-btn-primary"
            disabled={busy || !roleId}
          >
            {tr('إنشاء الحساب')}
          </button>
        </>
      }
    >
      <form id="staff-form" onSubmit={submit} style={{ display: 'grid', gap: 12 }}>
        {error ? (
          <Alert tone="bad" title={error}>
            {needsTwoSteps ? (
              <Link href="/account/security">{tr('فعّل التحقق بخطوتين')}</Link>
            ) : null}
          </Alert>
        ) : null}
        {code ? null : (
          <>
            <Field
              label={tr('كود الشركة')}
              value={newCode}
              onChange={(e) => setNewCode(e.target.value.toLowerCase())}
              pattern="[a-z0-9][a-z0-9\-]{2,29}"
              required
              dir="ltr"
              autoComplete="off"
            />
            <p className="t-muted" style={{ margin: 0 }}>
              {tr('يكتبه كل موظف عند الدخول. حروف إنجليزية وأرقام وشرطة، ولا يمكن تغييره لاحقًا.')}
            </p>
          </>
        )}
        <Field
          label={tr('اسم المستخدم')}
          value={username}
          onChange={(e) => setUsername(e.target.value.toLowerCase())}
          pattern="[a-z0-9][a-z0-9._\-]{2,30}"
          title={tr('حروف إنجليزية وأرقام، من 3 إلى 31 حرفًا')}
          required
          dir="ltr"
          autoComplete="off"
        />
        <PasswordField value={password} onChange={setPassword} />
        <SelectField label={tr('الدور')} value={roleId} onChange={(e) => setRoleId(e.target.value)}>
          <option value="">{tr('اختر الدور')}</option>
          {choices.map((r) => (
            <option key={r.id} value={r.id}>
              {nameOf(r)}
            </option>
          ))}
        </SelectField>
        {branches?.length ? (
          <SelectField
            label={tr('نطاق الدور')}
            value={branchId}
            onChange={(e) => setBranchId(e.target.value)}
          >
            <option value="">{tr('الشركة كلها')}</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {nameOf(b)}
              </option>
            ))}
          </SelectField>
        ) : null}
        {choices.length === 0 ? (
          <Alert tone="info" title={tr('أنشئ دورًا أولًا من «الأدوار والصلاحيات».')} />
        ) : null}
      </form>
    </Dialog>
  );
}

export function ResetPasswordDialog({
  member,
  code,
  onClose,
  onDone,
}: {
  member: MemberView;
  code: string | null;
  onClose: () => void;
  onDone: (c: StaffCredentials) => void;
}) {
  const [password, setPassword] = useState(() => temporaryPassword());
  const [resetMfa, setResetMfa] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/v1/members/${member.id}/reset-password`, {
        method: 'POST',
        body: { password, resetMfa },
      });
      onDone({ code: code ?? '', username: member.email.split('@')[0] ?? '', password });
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={tr('كلمة مرور جديدة لـ {name}', { name: member.email })}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إلغاء')}
          </button>
          <button type="submit" form="reset-form" className="t-btn t-btn-primary" disabled={busy}>
            {tr('تغيير كلمة المرور')}
          </button>
        </>
      }
    >
      <form id="reset-form" onSubmit={submit} style={{ display: 'grid', gap: 12 }}>
        {error ? <Alert tone="bad" title={error} /> : null}
        <PasswordField value={password} onChange={setPassword} />
        <label className="t-check">
          <input
            type="checkbox"
            checked={resetMfa}
            onChange={(e) => setResetMfa(e.target.checked)}
          />
          {tr('إلغاء التحقق بخطوتين أيضًا (الموظف فقد هاتفه)')}
        </label>
        <p className="t-muted" style={{ margin: 0 }}>
          {tr('سيخرج الموظف من كل أجهزته، ويغيّر كلمة المرور عند دخوله.')}
        </p>
      </form>
    </Dialog>
  );
}

export function CredentialsDialog({
  credentials,
  onClose,
}: {
  credentials: StaffCredentials;
  onClose: () => void;
}) {
  const link = `${window.location.origin}/login?company=${encodeURIComponent(credentials.code)}`;
  const [copied, setCopied] = useState(false);
  // To paste into a message to the employee.
  async function copy() {
    await navigator.clipboard?.writeText(
      [
        `${tr('رابط الدخول')}: ${link}`,
        `${tr('اسم المستخدم')}: ${credentials.username}`,
        `${tr('كلمة مرور مؤقتة')}: ${credentials.password}`,
      ].join('\n'),
    );
    setCopied(true);
  }
  return (
    <Dialog
      title={tr('بيانات دخول الموظف')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={copy}>
            {copied ? tr('تم النسخ') : tr('نسخ البيانات')}
          </button>
          <button type="button" className="t-btn t-btn-primary" onClick={onClose}>
            {tr('تم')}
          </button>
        </>
      }
    >
      <p>{tr('سلّمها للموظف الآن، فلن تظهر كلمة المرور مرة أخرى.')}</p>
      <dl style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '8px 16px' }}>
        <dt>{tr('رابط الدخول')}</dt>
        <dd dir="ltr" style={{ margin: 0, textAlign: 'start', overflowWrap: 'anywhere' }}>
          {link}
        </dd>
        <dt>{tr('كود الشركة')}</dt>
        <dd dir="ltr" style={{ margin: 0, textAlign: 'start' }}>
          {credentials.code}
        </dd>
        <dt>{tr('اسم المستخدم')}</dt>
        <dd dir="ltr" style={{ margin: 0, textAlign: 'start' }}>
          {credentials.username}
        </dd>
        <dt>{tr('كلمة مرور مؤقتة')}</dt>
        <dd dir="ltr" style={{ margin: 0, textAlign: 'start', fontWeight: 700 }}>
          {credentials.password}
        </dd>
      </dl>
    </Dialog>
  );
}

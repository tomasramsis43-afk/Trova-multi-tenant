'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  CredentialsDialog,
  NewStaffDialog,
  ResetPasswordDialog,
  type StaffCredentials,
} from '../../../../components/members/staff-dialogs';
import { Alert, Dialog, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api, ApiError } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import { formatDate } from '../../../../lib/format';
import { MEMBER_STATUS } from '../../../../lib/labels';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import type { BranchView, InvitationView, MemberView, RoleView } from '../../../../lib/types';
import { tr, nameOf } from '../../../../lib/i18n';

/** Where a picked role applies: the whole company, or these branches. */
type Where = 'company' | Set<string>;

export default function MembersPage() {
  const { access, me } = useSession();
  const manage = can(access, 'members.manage');
  const invite = can(access, 'members.invite');
  /** Employee accounts and their passwords are the owner's alone. */
  const owner = access.isOwner;
  const [members, setMembers] = useState<MemberView[] | null>(null);
  const [invitations, setInvitations] = useState<InvitationView[]>([]);
  const [roles, setRoles] = useState<RoleView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const [email, setEmail] = useState('');
  const [roleId, setRoleId] = useState('');
  /** Empty for the whole company. */
  const [branchId, setBranchId] = useState('');
  // Null when the list could not be loaded, which is not a company with no branches: the scope
  // of a role is then never assumed.
  const [loaded, setBranches] = useState<BranchView[] | null>([]);
  const branches = loaded ?? [];
  const unknown = loaded === null;
  const [editing, setEditing] = useState<MemberView | null>(null);
  const [picked, setPicked] = useState<Map<string, Where>>(new Map());
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [needsTwoSteps, setNeedsTwoSteps] = useState(false);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [resetting, setResetting] = useState<MemberView | null>(null);
  const [credentials, setCredentials] = useState<StaffCredentials | null>(null);

  const load = useCallback(async () => {
    try {
      const [m, i, r, b, c] = await Promise.all([
        api<MemberView[]>('/v1/members'),
        api<InvitationView[]>('/v1/invitations'),
        api<RoleView[]>('/v1/roles').catch(() => [] as RoleView[]),
        api<BranchView[]>('/v1/branches').catch(() => null),
        api<{ code: string | null }>('/v1/staff-accounts/code').catch(() => null),
      ]);
      setCode(c?.code ?? null);
      setBranches(Array.isArray(b) ? b : null);
      setMembers(m);
      setInvitations(i);
      setRoles(r);
      setError(null);
    } catch (err) {
      setError(messageFor(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, access.companyId]);

  const roleName = (id: string) => nameOf(roles.find((r) => r.id === id) ?? {});
  const branchName = (id: string | null) => nameOf(branches.find((b) => b.id === id) ?? {});
  /** The owner is owner of the whole company (the server refuses anything else). */
  const branchable = (id: string) =>
    (unknown || branches.length > 0) && roles.find((r) => r.id === id)?.key !== 'owner';

  /** "Role" for the whole company, "Role (branches)" for some. */
  function rolesText(m: MemberView) {
    const byRole = new Map<string, { key: string; at: (string | null)[] }>();
    for (const r of m.roles) {
      const entry = byRole.get(r.roleId) ?? { key: r.roleKey, at: [] };
      entry.at.push(r.scopeType === 'branch' ? r.scopeId : null);
      byRole.set(r.roleId, entry);
    }
    return [...byRole]
      .map(([id, { key, at }]) => {
        const name = roleName(id) || key;
        if (at.includes(null)) return name;
        const where = at.map((b) => branchName(b) || tr('فرع محدد')).join(tr('، '));
        return `${name} (${where})`;
      })
      .join(tr('، '));
  }

  function openInvite() {
    setEmail('');
    setRoleId(roles[0]?.id ?? '');
    setBranchId('');
    setDialogError(null);
    setNeedsTwoSteps(false);
    setInviting(true);
  }

  async function sendInvite(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setDialogError(null);
    try {
      await api('/v1/invitations', {
        method: 'POST',
        body:
          branchId && branchId !== 'company' && branchable(roleId)
            ? { email, roleId, scopeType: 'branch', scopeId: branchId }
            : { email, roleId, scopeType: 'tenant' },
      });
      setInviting(false);
      setNotice(tr('أُرسلت دعوة إلى {email}.', { email }));
      await load();
    } catch (err) {
      setNeedsTwoSteps(err instanceof ApiError && err.code === 'MFA_SETUP_REQUIRED');
      setDialogError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    try {
      await api(`/v1/invitations/${id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(messageFor(err));
    }
  }

  function scopesOf(m: MemberView) {
    const next = new Map<string, Where>();
    for (const r of m.roles) {
      const was = next.get(r.roleId);
      if (r.scopeType === 'tenant') next.set(r.roleId, 'company');
      else if (was !== 'company') next.set(r.roleId, new Set([...(was ?? []), r.scopeId!]));
    }
    return next;
  }

  function openRoles(m: MemberView) {
    setPicked(scopesOf(m));
    setDialogError(null);
    setEditing(m);
  }

  const setWhere = (id: string, where: Where | null) =>
    setPicked((p) => {
      const next = new Map(p);
      if (where === null) next.delete(id);
      else next.set(id, where);
      return next;
    });
  const unfinished = [...picked.values()].some((w) => w !== 'company' && w.size === 0);

  /** A role checked again comes back as the member holds it. */
  function toggleRole(id: string, on: boolean) {
    if (!on) return setWhere(id, null);
    const had = editing ? scopesOf(editing).get(id) : undefined;
    // Without the branches, a new role waits for its scope to be chosen.
    setWhere(id, had ?? (unknown && branchable(id) ? new Set() : 'company'));
  }

  const noBranches = unknown ? (
    <Alert tone="bad" title={tr('تعذّر تحميل الفروع، فلا يمكن اختيار فروع محددة الآن.')} />
  ) : null;

  async function saveRoles() {
    if (!editing) return;
    setBusy(true);
    setDialogError(null);
    type Assigned = { roleId: string } & (
      { scopeType: 'tenant' } | { scopeType: 'branch'; scopeId: string }
    );
    const roles = [...picked].flatMap(([roleId, where]): Assigned[] =>
      where === 'company'
        ? [{ roleId, scopeType: 'tenant' as const }]
        : [...where].map((scopeId) => ({ roleId, scopeType: 'branch' as const, scopeId })),
    );
    try {
      await api(`/v1/members/${editing.id}/roles`, { method: 'PUT', body: { roles } });
      setEditing(null);
      await load();
    } catch (err) {
      setDialogError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  async function enable(m: MemberView) {
    try {
      await api(`/v1/members/${m.id}/enable`, { method: 'POST' });
      await load();
    } catch (err) {
      setError(messageFor(err));
    }
  }

  async function staffDone(c: StaffCredentials) {
    setAdding(false);
    setResetting(null);
    setCredentials(c);
    await load();
  }

  async function disable(m: MemberView) {
    try {
      await api(`/v1/members/${m.id}/disable`, { method: 'POST' });
      await load();
    } catch (err) {
      setError(messageFor(err));
    }
  }

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('المستخدمون والدعوات')}</h1>
          <p className="t-muted">
            {members
              ? tr('{n} مستخدمًا', { n: members.length }, members.length === 1 ? 'one' : undefined)
              : ' '}
          </p>
        </div>
        {invite ? (
          <div className="t-row t-push">
            {owner ? (
              <button type="button" className="t-btn t-btn-primary" onClick={() => setAdding(true)}>
                {tr('موظف جديد باسم مستخدم')}
              </button>
            ) : null}
            <button type="button" className="t-btn t-btn-ghost" onClick={openInvite}>
              {tr('دعوة مستخدم', undefined, 'do')}
            </button>
          </div>
        ) : null}
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {notice ? <Alert tone="info" title={notice} /> : null}
      {code ? <p className="t-muted">{tr('كود الشركة لدخول الموظفين: {code}', { code })}</p> : null}
      {noBranches}
      <section className="t-panel">
        {!members ? (
          error ? null : (
            <Loading />
          )
        ) : (
          <div className="t-tablewrap">
            <table className="t-table t-members">
              <thead>
                <tr>
                  <th>{tr('المستخدم')}</th>
                  <th>{tr('الأدوار')}</th>
                  <th>{tr('الحالة')}</th>
                  <th>{tr('انضم')}</th>
                  {manage ? <th /> : null}
                </tr>
              </thead>
              <tbody>
                {members.map((m) => {
                  const st = MEMBER_STATUS[m.status] ?? { text: m.status, tone: '' };
                  const self = m.userId === me.user.id;
                  return (
                    <tr key={m.id}>
                      <td className="c-who" dir="ltr" style={{ textAlign: 'start' }}>
                        {m.email}
                        {m.support ? (
                          <span className="t-muted"> {tr('(زيارة دعم Trova)')}</span>
                        ) : null}
                      </td>
                      <td className="c-roles">{rolesText(m)}</td>
                      <td className="c-status">
                        <span className={`t-badge ${st.tone}`}>{tr(st.text)}</span>
                      </td>
                      <td className="t-num c-joined">{formatDate(m.joinedAt)}</td>
                      {manage ? (
                        <td className="c-actions">
                          {m.status === 'active' ? (
                            <div className="t-row">
                              <button
                                type="button"
                                className="t-btn t-btn-ghost t-btn-sm"
                                onClick={() => openRoles(m)}
                              >
                                {tr('الأدوار')}
                              </button>
                              {!self ? (
                                <button
                                  type="button"
                                  className="t-btn t-btn-danger-quiet t-btn-sm"
                                  onClick={() => disable(m)}
                                >
                                  {tr('إيقاف', undefined, 'member')}
                                </button>
                              ) : null}
                              {m.staff && owner ? (
                                <button
                                  type="button"
                                  className="t-btn t-btn-ghost t-btn-sm"
                                  onClick={() => setResetting(m)}
                                >
                                  {tr('كلمة المرور')}
                                </button>
                              ) : null}
                            </div>
                          ) : m.staff && owner ? (
                            <button
                              type="button"
                              className="t-btn t-btn-ghost t-btn-sm"
                              onClick={() => enable(m)}
                            >
                              {tr('تشغيل', undefined, 'member')}
                            </button>
                          ) : null}
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <h2 style={{ fontSize: 16, margin: '24px 0 8px' }}>{tr('دعوات معلّقة')}</h2>
      <section className="t-panel">
        {invitations.length === 0 ? (
          <Empty title={tr('لا توجد دعوات معلّقة')} icon="info" />
        ) : (
          <ul className="t-list">
            {invitations.map((i) => (
              <li key={i.id} className="t-list-row">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div dir="ltr" style={{ fontWeight: 700, textAlign: 'start' }}>
                    {i.email}
                  </div>
                  <div className="t-muted" style={{ fontSize: 13 }}>
                    {roleName(i.roleId)}
                    {i.scopeType === 'branch'
                      ? ` (${branchName(i.scopeId) || tr('فرع محدد')})`
                      : ''}
                    {' · '}
                    {tr('تنتهي {date}', { date: formatDate(i.expiresAt) })}
                  </div>
                </div>
                {invite ? (
                  <button
                    type="button"
                    className="t-btn t-btn-danger-quiet t-btn-sm"
                    onClick={() => revoke(i.id)}
                  >
                    {tr('إلغاء الدعوة')}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
      {adding ? (
        <NewStaffDialog
          roles={roles}
          branches={loaded}
          code={code}
          onClose={() => setAdding(false)}
          onDone={staffDone}
        />
      ) : null}
      {resetting ? (
        <ResetPasswordDialog
          member={resetting}
          code={code}
          onClose={() => setResetting(null)}
          onDone={staffDone}
        />
      ) : null}
      {credentials ? (
        <CredentialsDialog credentials={credentials} onClose={() => setCredentials(null)} />
      ) : null}
      {inviting ? (
        <Dialog
          title={tr('دعوة مستخدم', undefined, 'do')}
          onClose={() => setInviting(false)}
          footer={
            <>
              <button
                type="button"
                className="t-btn t-btn-ghost"
                onClick={() => setInviting(false)}
              >
                {tr('إلغاء')}
              </button>
              <button
                type="submit"
                form="invite-form"
                className="t-btn t-btn-primary"
                disabled={busy || !roleId || (unknown && branchable(roleId) && !branchId)}
              >
                {tr('إرسال الدعوة')}
              </button>
            </>
          }
        >
          <form id="invite-form" onSubmit={sendInvite} style={{ display: 'grid', gap: 12 }}>
            {dialogError ? (
              <Alert tone="bad" title={dialogError}>
                {needsTwoSteps ? (
                  <Link href="/account/security">{tr('فعّل التحقق بخطوتين')}</Link>
                ) : null}
              </Alert>
            ) : null}
            {noBranches}
            <Field
              label={tr('البريد الإلكتروني')}
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              dir="ltr"
            />
            <SelectField
              label={tr('الدور')}
              value={roleId}
              onChange={(e) => setRoleId(e.target.value)}
            >
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {nameOf(r)}
                </option>
              ))}
            </SelectField>
            {branchable(roleId) ? (
              <>
                <SelectField
                  label={tr('نطاق الدور')}
                  value={branchId}
                  onChange={(e) => setBranchId(e.target.value)}
                >
                  {unknown ? (
                    <>
                      <option value="">{tr('اختر النطاق')}</option>
                      <option value="company">{tr('الشركة كلها')}</option>
                    </>
                  ) : (
                    <option value="">{tr('الشركة كلها')}</option>
                  )}
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {nameOf(b)}
                    </option>
                  ))}
                </SelectField>
                {branchId && branchId !== 'company' ? (
                  <p className="t-muted" style={{ margin: 0 }}>
                    {tr(
                      'دور الفرع يفتح مستندات المبيعات لذلك الفرع فقط. لإضافة فروع أخرى عدّل الأدوار بعد قبول الدعوة.',
                    )}
                  </p>
                ) : null}
              </>
            ) : null}
          </form>
        </Dialog>
      ) : null}
      {editing ? (
        <Dialog
          title={tr('أدوار {email}', { email: editing.email })}
          onClose={() => setEditing(null)}
          footer={
            <>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setEditing(null)}>
                {tr('إلغاء')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-primary"
                onClick={saveRoles}
                disabled={busy || picked.size === 0 || unfinished}
              >
                {tr('حفظ')}
              </button>
            </>
          }
        >
          {dialogError ? <Alert tone="bad" title={dialogError} /> : null}
          {noBranches}
          {roles.map((r) => {
            const where = picked.get(r.id);
            return (
              <div key={r.id}>
                <label className="t-check">
                  <input
                    type="checkbox"
                    checked={where !== undefined}
                    onChange={() => toggleRole(r.id, where === undefined)}
                  />
                  {nameOf(r)}
                </label>
                {where !== undefined && branchable(r.id) ? (
                  <div style={{ marginInlineStart: 28, marginBottom: 8 }}>
                    <SelectField
                      label={tr('نطاق دور {role}', { role: nameOf(r) })}
                      value={where === 'company' ? 'company' : 'branches'}
                      onChange={(e) =>
                        setWhere(r.id, e.target.value === 'company' ? 'company' : new Set())
                      }
                    >
                      <option value="company">{tr('الشركة كلها')}</option>
                      <option value="branches">{tr('فروع محددة')}</option>
                    </SelectField>
                    {where !== 'company'
                      ? branches.map((b) => (
                          <label key={b.id} className="t-check">
                            <input
                              type="checkbox"
                              checked={where.has(b.id)}
                              onChange={() => {
                                const next = new Set(where);
                                if (!next.delete(b.id)) next.add(b.id);
                                setWhere(r.id, next);
                              }}
                            />
                            {nameOf(b)}
                          </label>
                        ))
                      : null}
                  </div>
                ) : null}
              </div>
            );
          })}
          {[...picked.values()].some((w) => w !== 'company') ? (
            <p className="t-muted" style={{ marginBottom: 0 }}>
              {tr('دور الفرع يفتح مستندات المبيعات لتلك الفروع فقط.')}
            </p>
          ) : null}
        </Dialog>
      ) : null}
    </>
  );
}

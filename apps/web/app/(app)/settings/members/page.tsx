'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Alert, Dialog, Empty, Field, Loading, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import { formatDate } from '../../../../lib/format';
import { MEMBER_STATUS } from '../../../../lib/labels';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import type { InvitationView, MemberView, RoleView } from '../../../../lib/types';
import { tr, nameOf } from '../../../../lib/i18n';

export default function MembersPage() {
  const { access, me } = useSession();
  const manage = can(access, 'members.manage');
  const invite = can(access, 'members.invite');
  const [members, setMembers] = useState<MemberView[] | null>(null);
  const [invitations, setInvitations] = useState<InvitationView[]>([]);
  const [roles, setRoles] = useState<RoleView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const [email, setEmail] = useState('');
  const [roleId, setRoleId] = useState('');
  const [editing, setEditing] = useState<MemberView | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [m, i, r] = await Promise.all([
        api<MemberView[]>('/v1/members'),
        api<InvitationView[]>('/v1/invitations'),
        api<RoleView[]>('/v1/roles').catch(() => [] as RoleView[]),
      ]);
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

  function openInvite() {
    setEmail('');
    setRoleId(roles[0]?.id ?? '');
    setDialogError(null);
    setInviting(true);
  }

  async function sendInvite(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setDialogError(null);
    try {
      await api('/v1/invitations', {
        method: 'POST',
        body: { email, roleId, scopeType: 'tenant' },
      });
      setInviting(false);
      setNotice(tr('أُرسلت دعوة إلى {email}.', { email }));
      await load();
    } catch (err) {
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

  function openRoles(m: MemberView) {
    setPicked(new Set(m.roles.filter((r) => r.scopeType === 'tenant').map((r) => r.roleId)));
    setDialogError(null);
    setEditing(m);
  }

  async function saveRoles() {
    if (!editing) return;
    setBusy(true);
    setDialogError(null);
    const kept = editing.roles.filter((r) => r.scopeType === 'branch');
    const roles = [
      ...[...picked].map((roleId) => ({ roleId, scopeType: 'tenant' as const })),
      ...kept.map((r) => ({ roleId: r.roleId, scopeType: 'branch' as const, scopeId: r.scopeId })),
    ];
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
            <button type="button" className="t-btn t-btn-primary" onClick={openInvite}>
              {tr('دعوة مستخدم', undefined, 'do')}
            </button>
          </div>
        ) : null}
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {notice ? <Alert tone="info" title={notice} /> : null}
      <section className="t-panel">
        {!members ? (
          <Loading />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('البريد الإلكتروني')}</th>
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
                      <td dir="ltr" style={{ textAlign: 'start' }}>
                        {m.email}
                        {m.support ? (
                          <span className="t-muted"> {tr('(زيارة دعم Trova)')}</span>
                        ) : null}
                      </td>
                      <td>{m.roles.map((r) => roleName(r.roleId) || r.roleKey).join(tr('، '))}</td>
                      <td>
                        <span className={`t-badge ${st.tone}`}>{tr(st.text)}</span>
                      </td>
                      <td className="t-num">{formatDate(m.joinedAt)}</td>
                      {manage ? (
                        <td>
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
                            </div>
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
                    {roleName(i.roleId)} · {tr('تنتهي {date}', { date: formatDate(i.expiresAt) })}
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
                disabled={busy || !roleId}
              >
                {tr('إرسال الدعوة')}
              </button>
            </>
          }
        >
          <form id="invite-form" onSubmit={sendInvite} style={{ display: 'grid', gap: 12 }}>
            {dialogError ? <Alert tone="bad" title={dialogError} /> : null}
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
                disabled={
                  busy ||
                  (picked.size === 0 && editing.roles.every((r) => r.scopeType === 'tenant'))
                }
              >
                {tr('حفظ')}
              </button>
            </>
          }
        >
          {dialogError ? <Alert tone="bad" title={dialogError} /> : null}
          {roles.map((r) => (
            <label key={r.id} className="t-check">
              <input
                type="checkbox"
                checked={picked.has(r.id)}
                onChange={() =>
                  setPicked((p) => {
                    const n = new Set(p);
                    if (!n.delete(r.id)) n.add(r.id);
                    return n;
                  })
                }
              />
              {nameOf(r)}
            </label>
          ))}
        </Dialog>
      ) : null}
    </>
  );
}

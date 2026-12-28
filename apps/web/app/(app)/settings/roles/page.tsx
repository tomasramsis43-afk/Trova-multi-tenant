'use client';

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Alert, Dialog, Empty, Field, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import { MODULE_NAME } from '../../../../lib/labels';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import type { PermissionDef, RoleView } from '../../../../lib/types';
import { tr, isEn, nameOf } from '../../../../lib/i18n';

interface Form {
  id: string | null;
  key: string;
  nameAr: string;
  nameEn: string;
  permissions: Set<string>;
}

const EMPTY: Form = { id: null, key: '', nameAr: '', nameEn: '', permissions: new Set() };

export default function RolesPage() {
  const { access } = useSession();
  const manage = can(access, 'roles.manage');
  const [roles, setRoles] = useState<RoleView[] | null>(null);
  const [catalog, setCatalog] = useState<PermissionDef[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [r, p] = await Promise.all([
        api<RoleView[]>('/v1/roles'),
        api<PermissionDef[]>('/v1/permissions'),
      ]);
      setRoles(r);
      setCatalog(p);
      setError(null);
    } catch (err) {
      setError(messageFor(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, access.companyId]);

  const byModule = useMemo(() => {
    const m = new Map<string, PermissionDef[]>();
    // Only the company's own apps are offered. What a role holds of the others stays in
    // the form's set, so saving keeps it.
    for (const p of catalog) {
      if (p.module !== 'core' && !access.modules.includes(p.module)) continue;
      m.set(p.module, [...(m.get(p.module) ?? []), p]);
    }
    return [...m.entries()];
  }, [catalog, access.modules]);

  function open(role: RoleView | null) {
    setFormError(null);
    setForm(
      role
        ? {
            id: role.id,
            key: role.key,
            nameAr: role.nameAr,
            nameEn: role.nameEn,
            permissions: new Set(role.permissions),
          }
        : { ...EMPTY, permissions: new Set() },
    );
  }

  function toggle(key: string) {
    setForm((f) => {
      if (!f) return f;
      const next = new Set(f.permissions);
      if (!next.delete(key)) next.add(key);
      return { ...f, permissions: next };
    });
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    setBusy(true);
    setFormError(null);
    const body = {
      nameAr: form.nameAr,
      nameEn: form.nameEn,
      permissions: [...form.permissions],
    };
    try {
      if (form.id) await api(`/v1/roles/${form.id}`, { method: 'PATCH', body });
      else await api('/v1/roles', { method: 'POST', body: { key: form.key, ...body } });
      setForm(null);
      await load();
    } catch (err) {
      setFormError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove(role: RoleView) {
    try {
      await api(`/v1/roles/${role.id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(messageFor(err));
    }
  }

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('الأدوار والصلاحيات')}</h1>
          <p className="t-muted">
            {roles
              ? tr('{n} أدوار', { n: roles.length }, roles.length === 1 ? 'one' : undefined)
              : ' '}
          </p>
        </div>
        {manage ? (
          <div className="t-row t-push">
            <button type="button" className="t-btn t-btn-primary" onClick={() => open(null)}>
              {tr('دور جديد')}
            </button>
          </div>
        ) : null}
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      <section className="t-panel">
        {!roles ? (
          <Loading />
        ) : roles.length === 0 ? (
          <Empty title={tr('لا توجد أدوار')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الدور')}</th>
                  <th>{tr('الصلاحيات')}</th>
                  <th>{tr('المستخدمون')}</th>
                  {manage ? <th /> : null}
                </tr>
              </thead>
              <tbody>
                {roles.map((r) => (
                  <tr key={r.id}>
                    <td>
                      {nameOf(r)}
                      <span className="t-sub">{isEn() ? r.nameAr : r.nameEn}</span>
                    </td>
                    <td className="t-num">{r.permissions.length}</td>
                    <td className="t-num">{r.memberCount}</td>
                    {manage ? (
                      <td>
                        {r.isSystem ? (
                          <span className="t-badge">{tr('دور نظام')}</span>
                        ) : (
                          <div className="t-row">
                            <button
                              type="button"
                              className="t-btn t-btn-ghost t-btn-sm"
                              onClick={() => open(r)}
                            >
                              {tr('تعديل')}
                            </button>
                            <button
                              type="button"
                              className="t-btn t-btn-danger-quiet t-btn-sm"
                              onClick={() => remove(r)}
                            >
                              {tr('حذف')}
                            </button>
                          </div>
                        )}
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {form ? (
        <Dialog
          wide
          title={form.id ? tr('تعديل دور') : tr('دور جديد')}
          onClose={() => setForm(null)}
          footer={
            <>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setForm(null)}>
                {tr('إلغاء')}
              </button>
              <button
                type="submit"
                form="role-form"
                className="t-btn t-btn-primary"
                disabled={busy}
              >
                {tr('حفظ')}
              </button>
            </>
          }
        >
          <form id="role-form" onSubmit={save} style={{ display: 'grid', gap: 12 }}>
            {formError ? <Alert tone="bad" title={formError} /> : null}
            {!form.id ? (
              <Field
                label={tr('المفتاح')}
                hint={tr('حروف إنجليزية صغيرة وأرقام و_')}
                value={form.key}
                onChange={(e) => setForm({ ...form, key: e.target.value })}
                pattern="[a-z][a-z0-9_]{1,40}"
                required
                dir="ltr"
              />
            ) : null}
            <Field
              label={tr('الاسم بالعربية')}
              value={form.nameAr}
              onChange={(e) => setForm({ ...form, nameAr: e.target.value })}
              required
            />
            <Field
              label={tr('الاسم بالإنجليزية')}
              value={form.nameEn}
              onChange={(e) => setForm({ ...form, nameEn: e.target.value })}
              required
              dir="ltr"
            />
            <div style={{ maxHeight: 320, overflowY: 'auto', display: 'grid', gap: 12 }}>
              {byModule.map(([module, perms]) => (
                <fieldset key={module} style={{ border: 0, padding: 0, margin: 0 }}>
                  <legend style={{ fontWeight: 700, marginBottom: 6 }}>
                    {tr(MODULE_NAME[module] ?? module)}
                  </legend>
                  {perms.map((p) => (
                    <label key={p.key} className="t-check">
                      <input
                        type="checkbox"
                        checked={form.permissions.has(p.key)}
                        onChange={() => toggle(p.key)}
                      />
                      {nameOf(p)}
                    </label>
                  ))}
                </fieldset>
              ))}
            </div>
          </form>
        </Dialog>
      ) : null}
    </>
  );
}

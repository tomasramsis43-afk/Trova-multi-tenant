'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  EMPLOYEES,
  END_REASON,
  Facts,
  LEAVE_TYPE,
  span,
  useBranches,
  useMay,
  useSave,
  type Employee,
  type EndReason,
  type Leave,
} from '../../../../components/hr/data';
import { EmployeeDialog } from '../../../../components/hr/employee-dialog';
import { LeaveDialog } from '../../../../components/hr/leave-dialog';
import {
  ConfirmDialog,
  DialogButtons,
  grid,
  Pending,
  useLoad,
} from '../../../../components/purchases/common';
import { Alert, Dialog, Empty, Field, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { today } from '../../../../lib/ledger';
import { PAYROLL_WORDING } from '../../../../lib/messages/hr';
import { tr, trx } from '../../../../lib/i18n';

export default function EmployeePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const may = useMay();
  const { branchName } = useBranches();
  const path = `${EMPLOYEES}/${id}`;
  const loaded = useLoad(() => api<Employee>(path), id, PAYROLL_WORDING);
  const [asking, setAsking] = useState<'edit' | 'leave' | 'end' | 'delete' | Leave | null>(null);
  const { busy, error, save } = useSave();

  if (!loaded.data) return <Pending error={loaded.error} retry={loaded.reload} />;
  const e = loaded.data;
  const manage = may('hr.employees.manage');
  const done = () => {
    setAsking(null);
    loaded.reload();
  };
  const act = async (fn: () => Promise<void>) => {
    await save(fn);
    done();
  };

  return (
    <>
      <div className="t-ph">
        <div>
          <p>
            <Link href="/hr">{tr('الموظفون')}</Link>
          </p>
          <h1>{e.nameAr}</h1>
        </div>
        <div className="t-row t-push">
          {may('payroll.runs.view') ? (
            <Link href={`/payroll/employees/${id}`} className="t-btn t-btn-secondary">
              {tr('الأجر والسلف')}
            </Link>
          ) : null}
          {manage ? (
            <>
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() => setAsking('edit')}
              >
                {tr('تعديل')}
              </button>
              {e.endDate ? (
                <button
                  type="button"
                  className="t-btn t-btn-secondary"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      await api(`${path}/reinstate`, { method: 'POST' });
                    })
                  }
                >
                  {tr('التراجع عن إنهاء الخدمة')}
                </button>
              ) : (
                <button
                  type="button"
                  className="t-btn t-btn-danger-quiet"
                  onClick={() => setAsking('end')}
                >
                  {tr('إنهاء الخدمة')}
                </button>
              )}
            </>
          ) : null}
        </div>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {e.endDate ? (
        <Alert
          tone="warn"
          title={tr('آخر يوم عمل {date}، السبب: {reason}.', {
            date: formatDate(e.endDate),
            reason: tr(END_REASON[e.endReason!]),
          })}
        >
          {may('payroll.runs.manage')
            ? tr('أنشئ التصفية النهائية من صفحة الأجر والسلف.')
            : tr('التصفية النهائية تصدر من قسم الرواتب.')}
        </Alert>
      ) : null}
      <div className="t-leadpage">
        <section className="t-panel" aria-labelledby="h-leaves">
          <div className="t-panel-h">
            <h2 id="h-leaves">{tr('الإجازات')}</h2>
            {manage ? (
              <button
                type="button"
                className="t-btn t-btn-secondary t-btn-sm t-push"
                onClick={() => setAsking('leave')}
              >
                {tr('تسجيل إجازة', undefined, 'action')}
              </button>
            ) : null}
          </div>
          {e.leaves.length === 0 ? (
            <Empty title={tr('لا توجد إجازات مسجلة')} icon="info" />
          ) : (
            <div className="t-tablewrap">
              <table className="t-table">
                <thead>
                  <tr>
                    <th>{tr('النوع')}</th>
                    <th>{tr('المدة')}</th>
                    <th className="n">{tr('الأيام')}</th>
                    <th>{tr('الأجر')}</th>
                    <th>{tr('ملاحظة')}</th>
                    {manage ? <th aria-label={tr('إجراءات')} /> : null}
                  </tr>
                </thead>
                <tbody>
                  {e.leaves.map((l) => (
                    <tr key={l.id}>
                      <td>{tr(LEAVE_TYPE[l.type])}</td>
                      <td>{span(l.startDate, l.endDate)}</td>
                      <td className="n t-num">{l.days}</td>
                      <td>{l.payPercent === null ? tr('حسب النظام') : `${l.payPercent}%`}</td>
                      <td>{l.notes ?? ''}</td>
                      {manage ? (
                        <td className="n">
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            aria-label={tr('حذف إجازة {span}', {
                              span: span(l.startDate, l.endDate),
                            })}
                            onClick={() => setAsking(l)}
                          >
                            {tr('حذف')}
                          </button>
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <div className="t-leadside">
          <section className="t-panel" aria-labelledby="h-facts">
            <div className="t-panel-h">
              <h2 id="h-facts">{tr('البيانات')}</h2>
            </div>
            <Facts
              facts={[
                [tr('رقم الموظف'), <span className="t-num">{e.code}</span>],
                [
                  tr('رصيد الإجازات'),
                  <b>
                    {trx(
                      '{days} يوم',
                      { days: <span className="t-num">{e.leaveBalance}</span> },
                      Number(e.leaveBalance) === 1 ? 'one' : undefined,
                    )}
                  </b>,
                ],
                [tr('المسمى الوظيفي'), e.jobTitle],
                [tr('القسم'), e.department],
                [tr('الفرع'), branchName(e.branchId)],
                [tr('التعيين'), <span className="t-num">{formatDate(e.hireDate)}</span>],
                [
                  tr('العقد'),
                  e.contractType === 'open'
                    ? tr('غير محدد المدة')
                    : e.contractEnd
                      ? tr('محدد المدة حتى {date}', { date: formatDate(e.contractEnd) })
                      : tr('محدد المدة'),
                ],
                [tr('الهوية'), e.nationalId],
                [tr('الجنسية'), e.nationality],
                [tr('الميلاد'), formatDate(e.birthDate)],
                [
                  tr('الجوال'),
                  e.phone ? (
                    <a className="t-num" href={`tel:${e.phone.replace(/[^\d+]/g, '')}`}>
                      {e.phone}
                    </a>
                  ) : null,
                ],
                [tr('البريد'), e.email ? <a href={`mailto:${e.email}`}>{e.email}</a> : null],
              ]}
            />
            {e.notes ? (
              <p className="t-panel-b" style={{ whiteSpace: 'pre-wrap', paddingTop: 0 }}>
                {e.notes}
              </p>
            ) : null}
            {manage ? (
              <div className="t-panel-f">
                <button
                  type="button"
                  className="t-btn t-btn-ghost t-btn-sm"
                  onClick={() => setAsking('delete')}
                >
                  {tr('حذف الموظف')}
                </button>
              </div>
            ) : null}
          </section>
        </div>
      </div>
      {asking === 'edit' ? (
        <EmployeeDialog employee={e} onClose={() => setAsking(null)} onSaved={done} />
      ) : asking === 'leave' ? (
        <LeaveDialog employee={e} onClose={() => setAsking(null)} onSaved={done} />
      ) : asking === 'end' ? (
        <EndDialog employee={e} onClose={() => setAsking(null)} onSaved={done} />
      ) : asking === 'delete' ? (
        <ConfirmDialog
          danger
          title={tr('حذف الموظف')}
          confirm={tr('حذف')}
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() =>
            void save(async () => {
              await api(path, { method: 'DELETE' });
              router.push('/hr');
            }).then((ok) => !ok && setAsking(null))
          }
        >
          {tr(
            'تُحذف بيانات {name} وإجازاته وراتبه نهائيًا. الحذف لمن أُضيف بالخطأ فقط، ومن له رواتب سابقة تُنهى خدمته ولا يُحذف.',
            { name: e.nameAr },
          )}
        </ConfirmDialog>
      ) : asking ? (
        <ConfirmDialog
          danger
          title={tr('حذف الإجازة')}
          confirm={tr('حذف')}
          busy={busy}
          onClose={() => setAsking(null)}
          onConfirm={() =>
            void act(async () => {
              await api(`/v1/hr/leaves/${asking.id}`, { method: 'DELETE' });
            })
          }
        >
          {tr('تُحذف إجازة {type} {span}، وتعود أيامها إلى الرصيد إن كانت سنوية.', {
            type: tr(LEAVE_TYPE[asking.type]),
            span: span(asking.startDate, asking.endDate),
          })}
        </ConfirmDialog>
      ) : null}
    </>
  );
}

function EndDialog({
  employee,
  onClose,
  onSaved,
}: {
  employee: Employee;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [endDate, setEndDate] = useState(today());
  const [reason, setReason] = useState<EndReason | ''>('');
  const { busy, error, save } = useSave();
  return (
    <Dialog
      title={tr('إنهاء خدمة {name}', { name: employee.nameAr })}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('إنهاء الخدمة')}
          disabled={busy || !endDate || !reason}
          onSave={() =>
            void save(async () => {
              await api(`${EMPLOYEES}/${employee.id}/end`, {
                method: 'POST',
                body: { endDate, reason },
              });
              onSaved();
            })
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <p>
        {tr(
          'السبب يحدد مكافأة نهاية الخدمة. راتب الشهر الأخير والإجازات المستحقة والسلف تُحسب في التصفية النهائية، لا في مسير الشهر.',
        )}
      </p>
      <div style={grid}>
        <Field
          label={tr('آخر يوم عمل')}
          type="date"
          value={endDate}
          onChange={(ev) => setEndDate(ev.target.value)}
        />
        <SelectField
          label={tr('السبب')}
          value={reason}
          onChange={(ev) => setReason(ev.target.value as EndReason)}
        >
          <option value="">{tr('اختر السبب')}</option>
          {Object.entries(END_REASON).map(([k, v]) => (
            <option key={k} value={k}>
              {tr(v)}
            </option>
          ))}
        </SelectField>
      </div>
    </Dialog>
  );
}

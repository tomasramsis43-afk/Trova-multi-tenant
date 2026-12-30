'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { LOAD_STATUS, type LoadFile } from '../../../../../../components/clinic/cssd-data';
import { ResultDialog } from '../../../../../../components/clinic/cssd-dialogs';
import { LoadPaper } from '../../../../../../components/clinic/cssd-paper';
import { SetUses } from '../../../../../../components/clinic/cssd-uses';
import { CLN, useClinicAccess } from '../../../../../../components/clinic/data';
import { FormDialog } from '../../../../../../components/clinic/form-dialog';
import { Pending, StatusBadge, useLoad } from '../../../../../../components/purchases/common';
import { Alert, SelectField } from '../../../../../../components/ui';
import { api } from '../../../../../../lib/api';
import { formatDate } from '../../../../../../lib/format';
import { tr } from '../../../../../../lib/i18n';
import { CLINIC_ERRORS } from '../../../../../../lib/messages/clinic';

/** One load: its readings and indicators, its sets and, when it failed, who got them. */
export default function LoadPage() {
  const { id } = useParams<{ id: string }>();
  const { writable } = useClinicAccess();
  const file = useLoad(() => api<LoadFile>(`${CLN}/cssd/loads/${id}`), id, CLINIC_ERRORS);
  const [dialog, setDialog] = useState<'result' | 'biological' | null>(null);
  const l = file.data;
  if (!l) return <Pending error={file.error} retry={file.reload} />;
  const done = () => {
    setDialog(null);
    file.reload();
  };
  const passed = (v: boolean | null) => (v === null ? tr('لم يُقرأ') : v ? tr('ناجح') : tr('فاشل'));
  return (
    <>
      <div className="t-ph">
        <div>
          <h1>
            {l.sterilizer} · {tr('دورة {n}', { n: l.cycleNo })}
          </h1>
          <p className="t-muted">
            <bdi dir="ltr">{formatDate(l.date)}</bdi> · {l.programme} · <bdi>{l.operator}</bdi>
          </p>
        </div>
        <Link className="t-btn t-btn-ghost t-push" href="/clinic/sterilization">
          {tr('رجوع')}
        </Link>
      </div>
      {l.recalledByOther ? (
        <Alert
          tone="bad"
          title={tr('سُحبت هذه الدورة لفشل المؤشر الحيوي لدورة أخرى على الجهاز نفسه.')}
        />
      ) : null}
      {l.recalled?.length ? (
        <Alert
          tone="bad"
          title={tr('سُحبت معها دورات لم يثبت تعقيمها: {list}', {
            list: l.recalled.map((x) => x.cycleNo).join(' · '),
          })}
        />
      ) : null}
      {l.status === 'failed' ? (
        <Alert
          tone="bad"
          title={tr('دورة فاشلة: أُعيدت أطقمها التي لم تخرج للمعالجة. راجع من وصلتهم.')}
        />
      ) : null}
      <div style={{ display: 'grid', gap: 16 }}>
        <section className="t-panel">
          <div className="t-panel-h">
            <StatusBadge status={l.status} of={LOAD_STATUS} />
          </div>
          <div className="t-panel-b" style={{ display: 'grid', gap: 8 }}>
            {l.resultAt ? (
              <>
                <div>
                  {tr('الحرارة {t} · الزمن {m} دقيقة', {
                    t: l.temperature!,
                    m: l.minutes!,
                  })}
                  {l.pressureKpa === null ? '' : ` · ${tr('الضغط {p}', { p: l.pressureKpa })}`}
                </div>
                <div>
                  {tr('المؤشر الفيزيائي')}: {passed(l.physicalPass)}
                </div>
                <div>
                  {tr('المؤشر الكيميائي')}: {passed(l.chemicalPass)}
                </div>
              </>
            ) : null}
            <div>
              {tr('المؤشر الحيوي')}: {passed(l.biologicalPass)}
              {l.biologicalRequired ? ` · ${tr('مطلوب قبل الصرف')}` : ''}
            </div>
            <div className="t-row" style={{ flexWrap: 'wrap', gap: 8 }}>
              {writable && !l.resultAt && l.status === 'running' ? (
                <button
                  type="button"
                  className="t-btn t-btn-primary"
                  onClick={() => setDialog('result')}
                >
                  {tr('تسجيل نتيجة الدورة')}
                </button>
              ) : null}
              {writable && l.biologicalPass === null ? (
                <button
                  type="button"
                  className="t-btn t-btn-secondary"
                  onClick={() => setDialog('biological')}
                >
                  {tr('قراءة المؤشر الحيوي')}
                </button>
              ) : null}
              <button type="button" className="t-btn t-btn-ghost" onClick={() => window.print()}>
                {tr('طباعة تقرير الدورة')}
              </button>
            </div>
          </div>
        </section>
        <section className="t-panel" aria-labelledby="h-sets">
          <div className="t-panel-h">
            <h2 id="h-sets">{tr('أطقم الدورة')}</h2>
          </div>
          <ul className="t-rows">
            {l.sets.map((s) => (
              <li key={s.id}>
                <span className="t-grow">
                  <Link href={`/clinic/sterilization/sets/${s.id}`}>
                    <bdi dir="ltr">{s.code}</bdi> · {s.name}
                  </Link>
                </span>
              </li>
            ))}
          </ul>
        </section>
        {l.uses.length ? (
          <section className="t-panel" aria-labelledby="h-uses">
            <div className="t-panel-h">
              <h2 id="h-uses">{tr('من وصلتهم أطقم هذه الدورة')}</h2>
            </div>
            <SetUses uses={l.uses} />
          </section>
        ) : null}
      </div>
      <LoadPaper load={l} />
      {dialog === 'result' ? (
        <ResultDialog loadId={id} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
      {dialog === 'biological' ? (
        <BiologicalDialog loadId={id} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
    </>
  );
}

function BiologicalDialog({
  loadId,
  onClose,
  onDone,
}: {
  loadId: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [value, setValue] = useState('');
  return (
    <FormDialog
      title={tr('قراءة المؤشر الحيوي')}
      path={`${CLN}/cssd/loads/${loadId}/biological`}
      ready={Boolean(value)}
      body={() => ({ pass: value === 'pass' })}
      onClose={onClose}
      onDone={onDone}
    >
      <SelectField label={tr('النتيجة')} value={value} onChange={(e) => setValue(e.target.value)}>
        <option value="">{tr('اختر')}</option>
        <option value="pass">{tr('ناجح (لا نمو)')}</option>
        <option value="fail">{tr('فاشل (ظهر نمو)')}</option>
      </SelectField>
      {value === 'fail' ? <Alert tone="bad" title={tr('تُسحب أطقم الدورة ويُوقف الجهاز.')} /> : null}
    </FormDialog>
  );
}

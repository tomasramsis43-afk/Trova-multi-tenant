'use client';

import { useState } from 'react';
import { Alert, Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import { buildExport } from '../../../../lib/export';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import { tr } from '../../../../lib/i18n';

export default function ExportPage() {
  const { access } = useSession();
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  if (!can(access, 'company.data.export')) {
    return <Empty title={tr('تنزيل البيانات متاح لمدير الشركة')} icon="info" />;
  }

  async function download() {
    setError(null);
    setDone(false);
    setProgress(tr('جارٍ التجهيز…'));
    try {
      const zip = await buildExport(api, (n, total) =>
        setProgress(tr('جارٍ التجهيز… {n} من {total}', { n: n + 1, total })),
      );
      const url = URL.createObjectURL(
        new Blob([zip as Uint8Array<ArrayBuffer>], { type: 'application/zip' }),
      );
      const a = document.createElement('a');
      a.href = url;
      a.download = `trova-${new Date().toISOString().slice(0, 10)}.zip`;
      a.click();
      URL.revokeObjectURL(url);
      setDone(true);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setProgress(null);
    }
  }

  return (
    <>
      <div className="t-ph">
        <h1>{tr('تنزيل بيانات الشركة')}</h1>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {done ? <Alert tone="info" title={tr('نزل الملف. احفظه في مكان آمن.')} /> : null}
      <section className="t-panel">
        <div className="t-panel-b">
          <p>
            {tr(
              'ملف مضغوط فيه جدول CSV لكل نوع من بياناتك، يفتح في Excel. أسماء الملفات والأعمدة بالإنجليزية.',
            )}
          </p>
          <p className="t-muted">
            {tr(
              'يحتوي على بيانات العملاء والموظفين ورواتبهم، فاحتفظ به لدى مدير الشركة. ولا يتضمن صور الموقع ولا مفاتيح الربط.',
            )}
          </p>
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={progress !== null}
            onClick={() => void download()}
          >
            {progress ?? tr('تنزيل كل البيانات')}
          </button>
        </div>
      </section>
    </>
  );
}

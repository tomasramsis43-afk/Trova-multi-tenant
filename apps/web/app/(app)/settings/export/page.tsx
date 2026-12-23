'use client';

import { useState } from 'react';
import { Alert, Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import { buildExport } from '../../../../lib/export';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

export default function ExportPage() {
  const { access } = useSession();
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  if (!can(access, 'company.data.export')) {
    return <Empty title="تنزيل البيانات متاح لمدير الشركة" icon="info" />;
  }

  async function download() {
    setError(null);
    setDone(false);
    setProgress('جارٍ التجهيز…');
    try {
      const zip = await buildExport(api, (n, total) =>
        setProgress(`جارٍ التجهيز… ${n + 1} من ${total}`),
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
        <h1>تنزيل بيانات الشركة</h1>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {done ? <Alert tone="info" title="نزل الملف. احفظه في مكان آمن." /> : null}
      <section className="t-panel">
        <div className="t-panel-b">
          <p>
            ملف مضغوط فيه جدول CSV لكل نوع من بياناتك، يفتح في Excel. أسماء الملفات والأعمدة
            بالإنجليزية.
          </p>
          <p className="t-muted">
            فيه بيانات العملاء والموظفين ورواتبهم، فخليه عند مدير الشركة. صور الموقع ومفاتيح الربط
            مش فيه.
          </p>
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={progress !== null}
            onClick={() => void download()}
          >
            {progress ?? 'تنزيل كل البيانات'}
          </button>
        </div>
      </section>
    </>
  );
}

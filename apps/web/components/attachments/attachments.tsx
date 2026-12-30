'use client';

import { useEffect, useState, type ChangeEvent } from 'react';
import { Alert } from '../ui';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { messageFor } from '../../lib/errors';
import { formatDate } from '../../lib/format';

export type AttachmentKind =
  | 'purchase-invoices'
  | 'expenses'
  | 'journal'
  | 'employees'
  | 'maintenance-orders'
  | 'clinic-orders'
  | 'clinic-approvals'
  | 'site-logs'
  | 'bank-guarantees'
  | 'clinic-consents'
  | 'clinic-device-checks'
  | 'rental-hand-over'
  | 'rental-return'
  | 'trip-deliveries';

interface FileRow {
  id: string;
  fileName: string;
  size: number;
  createdAt?: string;
}

const MAX_BYTES = 2 * 1024 * 1024;

const base64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

/** A site gets photos every day, so theirs are made small even when under the limit. */
const PHOTO_BYTES = 400 * 1024;
const PHOTOS: AttachmentKind[] = [
  'site-logs',
  'rental-hand-over',
  'rental-return',
  'trip-deliveries',
];

/** A phone photo is often over the limit: it is redrawn smaller, as a JPEG, before it goes. */
async function fitted(file: File, over: number): Promise<File> {
  if (file.size <= over || !file.type.startsWith('image/')) return file;
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext('2d');
  if (!context) return file;
  // A see-through PNG would turn black as a JPEG.
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.85));
  return blob && blob.size < file.size
    ? new File([blob], `${file.name.replace(/\.[^.]*$/, '')}.jpg`, { type: 'image/jpeg' })
    : file;
}

/** The files of one document: download, and add or remove for who may change it. */
export function Attachments({
  kind,
  id,
  canWrite,
  canDelete = canWrite,
}: {
  kind: AttachmentKind;
  id: string;
  canWrite: boolean;
  /** Where removing is allowed after adding no longer is. */
  canDelete?: boolean;
}) {
  const path = `/v1/attachments/${kind}/${id}`;
  const [rows, setRows] = useState<FileRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = () =>
    api<FileRow[]>(path).then(
      (r) => setRows(Array.isArray(r) ? r : []),
      (e) => setError(messageFor(e)),
    );
  useEffect(() => {
    void load();
  }, [path]);

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setBusy(false);
    }
  }

  function pick(e: ChangeEvent<HTMLInputElement>) {
    const picked = e.target.files?.[0];
    e.target.value = '';
    if (!picked) return;
    const tooBig = () => setError(tr('الملف أكبر من 2 ميجابايت.'));
    if (picked.size > MAX_BYTES && !picked.type.startsWith('image/')) return tooBig();
    void act(async () => {
      // A picture the browser cannot redraw is sent as it is, and judged by its size.
      const file = await fitted(picked, PHOTOS.includes(kind) ? PHOTO_BYTES : MAX_BYTES).catch(
        () => picked,
      );
      if (file.size > MAX_BYTES) return tooBig();
      await api(path, {
        method: 'POST',
        body: { fileName: file.name, data: await base64(file) },
      });
    });
  }

  return (
    <section className="t-panel" aria-label={tr('المرفقات')}>
      <div className="t-panel-h">
        <h2>{tr('المرفقات')}</h2>
      </div>
      <div className="t-panel-b">
        {error ? <Alert tone="bad" title={error} /> : null}
        {rows.length === 0 ? <p className="t-muted">{tr('لا توجد مرفقات.')}</p> : null}
        <ul>
          {rows.map((f) => (
            <li key={f.id} className="t-row">
              <a href={`${path}/${f.id}`} download={f.fileName}>
                {f.fileName}
              </a>
              <span className="t-faint t-num">{Math.ceil(f.size / 1024)} KB</span>
              {f.createdAt && PHOTOS.includes(kind) ? (
                <span className="t-faint">{formatDate(f.createdAt.slice(0, 10))}</span>
              ) : null}
              {canDelete ? (
                <button
                  type="button"
                  className="t-btn t-btn-ghost t-btn-sm"
                  disabled={busy}
                  aria-label={tr('حذف {name}', { name: f.fileName })}
                  onClick={() => {
                    if (window.confirm(tr('حذف {name}', { name: f.fileName }))) {
                      void act(() => api(`${path}/${f.id}`, { method: 'DELETE' }));
                    }
                  }}
                >
                  {tr('حذف')}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
        {canWrite ? (
          <label>
            <span className="t-sub">{tr('إضافة صورة أو PDF (حتى 2 ميجابايت)')}</span>
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp,application/pdf"
              disabled={busy}
              onChange={pick}
            />
          </label>
        ) : null}
      </div>
    </section>
  );
}

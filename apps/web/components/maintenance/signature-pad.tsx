'use client';

import { useRef, useState, type PointerEvent } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { DialogButtons } from '../purchases/common';
import { Dialog, Field } from '../ui';
import { FailureAlert, MNT, useMntSave } from './data';

const WIDTH = 600;
const HEIGHT = 220;

/** The customer signs with a finger on the technician's phone. */
export function SignatureDialog({
  orderId,
  name,
  onClose,
  onDone,
}: {
  orderId: string;
  name?: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [signed, setSigned] = useState(false);
  const [signerName, setName] = useState(name ?? '');
  const { busy, failure, save } = useMntSave();

  const point = (e: PointerEvent<HTMLCanvasElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return [
      ((e.clientX - box.left) * WIDTH) / box.width,
      ((e.clientY - box.top) * HEIGHT) / box.height,
    ] as const;
  };
  const pen = () => {
    const ctx = canvas.current?.getContext('2d');
    if (ctx) {
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.strokeStyle = '#111';
    }
    return ctx;
  };
  const clear = () => {
    canvas.current?.getContext('2d')?.clearRect(0, 0, WIDTH, HEIGHT);
    setSigned(false);
  };

  return (
    <Dialog
      title={tr('توقيع العميل')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('حفظ التوقيع')}
          disabled={busy || !signed || !signerName.trim()}
          onSave={() =>
            void save(async () => {
              const image = canvas.current!.toDataURL('image/png').split(',')[1]!;
              await api(`${MNT}/orders/${orderId}/signature`, {
                method: 'POST',
                body: { signerName: signerName.trim(), image },
              });
              onDone();
            })
          }
        />
      }
    >
      <FailureAlert failure={failure} />
      <Field
        label={tr('اسم الموقّع')}
        value={signerName}
        maxLength={100}
        onChange={(e) => setName(e.target.value)}
      />
      <p className="t-muted">{tr('أقرّ باستلام العمل. وقّع داخل الإطار.')}</p>
      <canvas
        ref={canvas}
        width={WIDTH}
        height={HEIGHT}
        className="mnt-sign"
        aria-label={tr('مساحة التوقيع')}
        onPointerDown={(e) => {
          const ctx = pen();
          if (!ctx) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drawing.current = true;
          const [x, y] = point(e);
          ctx.beginPath();
          ctx.moveTo(x, y);
        }}
        onPointerMove={(e) => {
          const ctx = canvas.current?.getContext('2d');
          if (!drawing.current || !ctx) return;
          const [x, y] = point(e);
          ctx.lineTo(x, y);
          ctx.stroke();
          setSigned(true);
        }}
        onPointerUp={() => {
          drawing.current = false;
        }}
        onPointerCancel={() => {
          drawing.current = false;
        }}
      />
      <button type="button" className="t-btn t-btn-ghost t-btn-sm" onClick={clear}>
        {tr('مسح التوقيع')}
      </button>
    </Dialog>
  );
}

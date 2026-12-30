'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { DISTRIBUTION_ERRORS } from '../../lib/messages/distribution';
import {
  dismiss,
  enqueue,
  offline,
  savedQueue,
  savedSnapshot,
  sync,
  withPending,
  type Call,
  type Op,
  type Queued,
  type Snapshot,
} from '../../lib/rep/queue';
import { OUTCOME } from '../distribution/data';
import { errorText, StatusBadge } from '../purchases/common';
import { Alert, Empty, Loading } from '../ui';
import { ReceiptPaper, receiptOf, type Receipt } from './receipt';
import { ShopScreen } from './shop-screen';

type State = 'loading' | 'ready' | 'signed-out' | 'problem';

export function RepApp({ call = api as Call }: { call?: Call }) {
  const [state, setState] = useState<State>('loading');
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [queue, setQueue] = useState<Queued[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [offlineNow, setOfflineNow] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);

  const refresh = useCallback(async () => {
    try {
      const fresh = await sync(call);
      setSnapshot(fresh);
      setQueue(savedQueue(fresh.rep.id));
      setOfflineNow(false);
      setProblem(null);
      setState('ready');
    } catch (err) {
      const saved = savedSnapshot();
      if (saved) {
        setSnapshot(saved);
        setQueue(savedQueue(saved.rep.id));
      }
      if (err instanceof ApiError && err.status === 401) {
        setState('signed-out');
      } else if (offline(err)) {
        setOfflineNow(true);
        setState(saved ? 'ready' : 'problem');
        if (!saved) setProblem(tr('تحتاج إلى الإنترنت في المرة الأولى لتحميل خط سيرك.'));
      } else {
        // A server fault must not take the screen away: the rep works on from what is saved.
        setProblem(errorText(err, DISTRIBUTION_ERRORS));
        setState(saved ? 'ready' : 'problem');
      }
    }
  }, [call]);

  useEffect(() => {
    void refresh();
    const again = () => void refresh();
    window.addEventListener('online', again);
    const timer = window.setInterval(again, 60_000);
    return () => {
      window.removeEventListener('online', again);
      window.clearInterval(timer);
    };
  }, [refresh]);

  if (state === 'loading') return <Loading />;
  if (state === 'signed-out') {
    return (
      <div className="t-app">
        <main className="t-page">
          <Empty title={tr('سجّل الدخول للمتابعة')} icon="info">
            <Link className="t-btn t-btn-primary" href="/login">
              {tr('دخول')}
            </Link>
          </Empty>
        </main>
      </div>
    );
  }
  if (state === 'problem' || !snapshot) {
    return (
      <div className="t-app">
        <main className="t-page">
          <Alert tone="bad" title={problem ?? ''} />
          <button type="button" className="t-btn" onClick={() => void refresh()}>
            {tr('إعادة المحاولة')}
          </button>
        </main>
      </div>
    );
  }

  const shown = withPending(snapshot, queue);
  const waiting = queue.filter((q) => q.status === 'pending').length;
  const refused = queue.filter((q) => q.status === 'refused');
  const shop = shown.customers.find((c) => c.id === open);
  const nameOf = (id: string) => shown.customers.find((c) => c.id === id)?.nameAr ?? '';

  const record = (op: Op, message: string) => {
    try {
      enqueue(snapshot.rep.id, op);
    } catch {
      setDone(null);
      setProblem(tr('تعذّر على الجوال حفظ العملية. أفرغ مساحة وحاول مرة أخرى.'));
      return false;
    }
    setProblem(null);
    setQueue(savedQueue(snapshot.rep.id));
    setDone(message);
    const at = shown.customers.find((c) => c.id === op.customerId);
    setReceipt(at ? receiptOf(op, shown, at, shown.items) : null);
    // Only this shop's screen: a slow location may answer after the rep moved on.
    setOpen((now) => (now === op.customerId ? null : now));
    void refresh();
    return true;
  };

  return (
    <div className="t-app">
      <main className="t-page">
        <div className="t-ph">
          <h1>{shown.rep.name}</h1>
          <div className="t-row t-push">
            <span className="t-muted">{shown.date}</span>
            <button type="button" className="t-btn t-btn-ghost" onClick={() => void refresh()}>
              {tr('مزامنة')}
            </button>
          </div>
        </div>
        {offlineNow ? (
          <Alert tone="warn" title={tr('لا يوجد اتصال بالإنترنت. ما تسجله محفوظ على الجوال.')} />
        ) : null}
        {waiting ? <Alert tone="info" title={`${tr('في انتظار الإرسال')}: ${waiting}`} /> : null}
        {problem ? <Alert tone="bad" title={problem} /> : null}
        {done ? <Alert tone="info" title={done} /> : null}
        {done && receipt ? (
          <>
            <button type="button" className="t-btn" onClick={() => window.print()}>
              {tr('طباعة الإيصال')}
            </button>
            <ReceiptPaper receipt={receipt} />
          </>
        ) : null}

        {refused.length ? (
          <section className="t-panel rep-panel">
            <h2>{tr('تحتاج إلى مراجعة المشرف')}</h2>
            <ul className="t-list">
              {refused.map((q) => (
                <li key={q.op.id} className="t-list-row t-row">
                  <span>
                    <strong>{nameOf(q.op.customerId)}</strong>{' '}
                    <span className="t-muted">
                      {tr(DISTRIBUTION_ERRORS[q.errorCode ?? ''] ?? 'لم تُقبل العملية.')}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="t-btn t-btn-ghost t-push"
                    onClick={() => {
                      dismiss(snapshot.rep.id, q.op.id);
                      setQueue(savedQueue(snapshot.rep.id));
                    }}
                  >
                    {tr('إخفاء')}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {shop ? (
          <ShopScreen
            key={shop.id}
            shop={shop}
            items={shown.items}
            currency={shown.currency}
            onBack={() => setOpen(null)}
            onRecord={record}
          />
        ) : shown.customers.length ? (
          <section className="t-panel rep-panel">
            <ul className="t-list">
              {shown.customers.map((c) => (
                <li key={c.id} className="t-list-row t-row">
                  <span>
                    <strong>{c.nameAr}</strong>
                    <span className="t-muted">
                      {' '}
                      {[c.district, c.city].filter(Boolean).join(' · ')}
                    </span>
                    {c.balance !== '0' ? (
                      <span className="t-muted">
                        {' '}
                        · {tr('عليه')} {c.balance}
                      </span>
                    ) : null}
                  </span>
                  <span className="t-row t-push">
                    {c.visit ? <StatusBadge status={c.visit} of={OUTCOME} /> : null}
                    <button
                      type="button"
                      className="t-btn"
                      onClick={() => {
                        setDone(null);
                        setOpen(c.id);
                      }}
                    >
                      {tr('افتح')}
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : (
          <Empty title={tr('لا يوجد عملاء على خط سير هذا اليوم')} icon="info" />
        )}
      </main>
    </div>
  );
}

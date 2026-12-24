'use client';

import { ImportLink } from '../../../components/import/import-link';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Board } from '../../../components/crm/board';
import {
  LEADS,
  STAGES,
  useOwners,
  type LeadList,
  type LeadRow,
  type LeadStatus,
  type Stage,
} from '../../../components/crm/data';
import { LeadDialog } from '../../../components/crm/lead-dialog';
import { Tracks } from '../../../components/crm/tracks';
import {
  Messages,
  salesMessage,
  Segments,
  useLoad,
  useMoney,
} from '../../../components/sales/common';
import { Empty, Loading } from '../../../components/ui';
import { api } from '../../../lib/api';
import { currencyLabel, formatDate } from '../../../lib/format';
import { isWaiting, openSentence, waitingSentence } from '../../../lib/leads';
import { sum, today } from '../../../lib/ledger';
import { can } from '../../../lib/nav';
import { useSession } from '../../../lib/session';
import { tr } from '../../../lib/i18n';

type View = 'tracks' | 'board';
const VIEW_KEY = 'trova-leads-view';
function savedView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === 'board' ? 'board' : 'tracks';
  } catch {
    return 'tracks';
  }
}

export default function LeadsPage() {
  const { me, access } = useSession();
  const router = useRouter();
  const { currency, money } = useMoney();
  const manage = can(access, 'crm.leads.manage');
  const { owners, ownerName } = useOwners();
  const [status, setStatus] = useState<LeadStatus>('open');
  const [ownerId, setOwnerId] = useState('');
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setSearch(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const stages = useLoad(() => api<Stage[]>(STAGES), 'stages');
  const list = useLoad(async () => {
    const p = new URLSearchParams({ status });
    if (ownerId) p.set('ownerId', ownerId);
    if (search) p.set('q', search);
    return { status, ...(await api<LeadList>(`${LEADS}?${p}`)) };
  }, `${status}|${ownerId}|${search}`);
  const [creating, setCreating] = useState(false);
  const [view, setView] = useState<View>(savedView);
  function choose(v: View) {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      // Private browsing: the choice lasts for this visit only.
    }
  }

  // A move shows at once. It is forgotten when the server's list arrives, or if it is refused.
  const [moves, setMoves] = useState<Record<string, { stageId: string; done: boolean }>>({});
  const moving = useRef(new Set<string>());
  const [failed, setFailed] = useState<{ id: string; text: string } | null>(null);
  const [said, setSaid] = useState('');
  useEffect(() => {
    setMoves((m) => Object.fromEntries(Object.entries(m).filter(([, v]) => !v.done)));
  }, [list.data]);

  async function move(lead: LeadRow, stageId: string) {
    if (moving.current.has(lead.id)) return;
    moving.current.add(lead.id);
    setMoves((m) => ({ ...m, [lead.id]: { stageId, done: false } }));
    setFailed(null);
    setSaid('');
    try {
      await api(`${LEADS}/${lead.id}`, { method: 'PATCH', body: { stageId } });
      setMoves((m) => ({ ...m, [lead.id]: { stageId, done: true } }));
      setSaid(
        tr('نُقلت «{title}» إلى «{stageId}».', { title: lead.title, stageId: stageName(stageId) }),
      );
    } catch (err) {
      setMoves((m) => Object.fromEntries(Object.entries(m).filter(([id]) => id !== lead.id)));
      setFailed({ id: lead.id, text: salesMessage(err) });
    }
    moving.current.delete(lead.id);
    list.reload();
  }

  const loaded = list.data?.status === status ? list.data : null;
  const data = useMemo(
    () =>
      loaded && {
        ...loaded,
        rows: loaded.rows.map((r) => (moves[r.id] ? { ...r, stageId: moves[r.id]!.stageId } : r)),
      },
    [loaded, moves],
  );
  const total = data?.totals.reduce((n, t) => n + t.count, 0) ?? 0;
  const filtered = Boolean(ownerId || search);
  const stageName = (id: string) => stages.data?.find((s) => s.id === id)?.name ?? '';
  const open = status === 'open';
  const tracks = open && view === 'tracks';
  const now = today();
  const headline =
    open && data
      ? waitingSentence(data.rows.filter((r) => isWaiting(r, now)).length, total > data.rows.length)
      : tr('العملاء المحتملون');
  const value = sum(data?.totals.map((t) => t.value) ?? []);

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{headline}</h1>
          {open && data ? (
            <p className="t-leads-sum">
              {openSentence(
                total,
                value === '0' ? null : `${money(value)} ${currencyLabel(currency)}`,
              )}
              {tracks && total > 0 ? tr(' سُمك الخط على قدر المبلغ.') : null}
            </p>
          ) : null}
        </div>
        <div className="t-row t-push">
          <Link href="/crm/activities" className="t-btn t-btn-secondary">
            {tr('المتابعات')}
          </Link>
          <ImportLink kind="leads" />
          {manage ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={!stages.data}
              onClick={() => setCreating(true)}
            >
              {tr('فرصة جديدة')}
            </button>
          ) : null}
        </div>
      </div>
      <Messages error={stages.error ?? list.error ?? (tracks ? null : failed?.text)} />
      <p className="t-sr" aria-live="polite">
        {said}
      </p>
      <div className="t-row">
        <Segments<LeadStatus>
          label={tr('الحالة')}
          value={status}
          onChange={setStatus}
          options={[
            ['open', tr('مفتوحة')],
            ['won', tr('رابحة')],
            ['lost', tr('خاسرة')],
          ]}
        />
        <input
          className="t-input"
          style={{ flex: '1 1 200px', width: 'auto', maxWidth: 360 }}
          type="search"
          aria-label={tr('بحث')}
          placeholder={tr('بحث بالعنوان أو الاسم أو الجوال')}
          maxLength={100}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select
          className="t-select"
          style={{ width: 'auto', maxWidth: 240 }}
          aria-label={tr('المسؤول')}
          value={ownerId}
          onChange={(e) => setOwnerId(e.target.value)}
        >
          <option value="">{tr('كل المسؤولين')}</option>
          <option value={me.user.id}>{tr('فرصي أنا')}</option>
          {owners
            .filter((o) => o.userId !== me.user.id)
            .map((o) => (
              <option key={o.userId} value={o.userId}>
                {o.email}
              </option>
            ))}
        </select>
        {open ? (
          <div className="t-push">
            <Segments<View>
              label={tr('طريقة العرض')}
              value={view}
              onChange={choose}
              options={[
                ['tracks', tr('مسارات')],
                ['board', tr('أعمدة')],
              ]}
            />
          </div>
        ) : null}
      </div>
      {data && total > data.rows.length ? (
        <p className="t-muted">
          {tr('يظهر أحدث {shown} من {total}. ابحث أو اختر مسؤولًا لترى الباقي.', {
            shown: data.rows.length,
            total,
          })}
        </p>
      ) : null}
      {!data || !stages.data ? (
        list.error || stages.error ? null : (
          <Loading />
        )
      ) : data.rows.length === 0 && (filtered || status !== 'open') ? (
        <section className="t-panel">
          <Empty title={tr('لا توجد فرص مطابقة')} icon="info" />
        </section>
      ) : data.rows.length === 0 ? (
        <section className="t-panel">
          <Empty title={tr('لا توجد فرص بعد')} icon="info">
            {manage
              ? tr('سجّل كل من سأل عن خدمتك كفرصة، وحدد موعد متابعته حتى البيع.')
              : tr('ستظهر هنا الفرص عند تسجيلها.')}
          </Empty>
        </section>
      ) : tracks ? (
        <Tracks
          stages={stages.data}
          list={data}
          failed={failed}
          onMove={manage ? (l, s) => void move(l, s) : undefined}
        />
      ) : open ? (
        <Board
          stages={stages.data}
          list={data}
          ownerName={ownerName}
          onMove={manage ? (l, s) => void move(l, s) : undefined}
        />
      ) : (
        <section className="t-panel">
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الفرصة')}</th>
                  <th>{tr('الاسم')}</th>
                  <th className="n">{tr('القيمة')}</th>
                  <th>{tr('آخر مرحلة')}</th>
                  {status === 'lost' ? <th>{tr('السبب')}</th> : null}
                  <th>{tr('المسؤول')}</th>
                  <th>{tr('أُغلقت')}</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link href={`/crm/${r.id}`}>{r.title}</Link>
                    </td>
                    <td>{r.contactName ?? ''}</td>
                    <td className="n t-num">{r.expectedValue ? money(r.expectedValue) : '—'}</td>
                    <td>{stageName(r.stageId)}</td>
                    {status === 'lost' ? <td>{r.lostReason}</td> : null}
                    <td>{ownerName(r.ownerId)}</td>
                    <td className="t-num">{formatDate(r.closedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {creating && stages.data ? (
        <LeadDialog
          stages={stages.data}
          onClose={() => setCreating(false)}
          onSaved={(id) => router.push(`/crm/${id}`)}
        />
      ) : null}
    </>
  );
}

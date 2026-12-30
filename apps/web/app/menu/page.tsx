'use client';

// The menu a guest opens from the QR code on the table. The secret is after # in the address.
// What is sent waits for the staff; nothing reaches the kitchen from here.

import { add, mul } from '@trova/money';
import { useEffect, useState } from 'react';
import { formatAmount } from '../../lib/format';

interface Item {
  itemId: string;
  name: string;
  price: string | null;
  withTax: boolean;
  taxRate: string | null;
  groupIds: string[];
}
interface Group {
  id: string;
  name: string;
  minChoices: number;
  maxChoices: number;
  options: { id: string; name: string; price: string | null }[];
}
interface Page {
  company: string;
  currency: string;
  table: string;
  sections: { id: string; name: string; items: Item[] }[];
  groups: Group[];
}
interface Picked {
  key: string;
  itemId: string;
  name: string;
  optionIds: string[];
  optionNames: string[];
  price: string;
  qty: number;
}

const URL_ = '/v1/public/table-menu';
const headers = () => ({ 'x-table-token': window.location.hash.slice(1) });

const STATUS: Record<string, string> = {
  pending: 'أُرسل طلبك. ينتظر تأكيد النادل.',
  accepted: 'قَبِل النادل طلبك.',
  rejected: 'اعتذر المطعم عن الطلب. تحدّث مع النادل.',
};

const PROBLEMS: Record<string, string> = {
  ITEM_NOT_ON_MENU: 'صنف لم يعد متاحًا. أعد تحميل الصفحة.',
  OPTION_NOT_FOUND: 'أحد الخيارات تغيّر. أعد تحميل الصفحة.',
  QR_TOO_MANY: 'لديك طلبات تنتظر النادل. انتظر قليلًا.',
  QR_LINK_NOT_FOUND: 'هذا الرمز لم يعد يعمل. اطلب من النادل.',
};

export default function TableMenuPage() {
  const [data, setData] = useState<Page | null>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'offline' | 'gone'>('loading');
  const [cart, setCart] = useState<Picked[]>([]);
  const [choosing, setChoosing] = useState<{ item: Item; picked: string[] } | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [sent, setSent] = useState<{ id: string; status: string } | null>(null);
  /** The id of a send that may have gone through: sending again must not order twice. */
  const [requestId, setRequestId] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    fetch(URL_, { headers: headers(), cache: 'no-store', credentials: 'omit' }).then(
      async (res) => {
        const body = res.ok ? ((await res.json()) as Page) : null;
        if (stopped) return;
        setData(body);
        setState(body ? 'ok' : res.status === 404 ? 'gone' : 'offline');
      },
      () => {
        if (!stopped) setState('offline');
      },
    );
    return () => {
      stopped = true;
    };
  }, []);

  useEffect(() => {
    if (sent?.status !== 'pending') return;
    const timer = setInterval(() => {
      fetch(`${URL_}/requests/${sent.id}`, {
        headers: headers(),
        cache: 'no-store',
        credentials: 'omit',
      })
        .then(async (res) => {
          if (!res.ok) return;
          const body = (await res.json()) as { status: string };
          setSent({ id: sent.id, status: body.status });
        })
        .catch(() => undefined);
    }, 10_000);
    return () => clearInterval(timer);
  }, [sent]);

  function put(item: Item, optionIds: string[]) {
    const options = data!.groups.flatMap((g) => g.options).filter((o) => optionIds.includes(o.id));
    const price = add(item.price ?? '0', ...options.map((o) => o.price ?? '0'));
    const key = `${item.itemId}:${[...optionIds].sort().join(',')}`;
    setRequestId(null);
    setSent(null);
    setCart((c) =>
      c.some((l) => l.key === key)
        ? c.map((l) => (l.key === key ? { ...l, qty: Math.min(20, l.qty + 1) } : l))
        : [
            ...c,
            {
              key,
              itemId: item.itemId,
              name: item.name,
              optionIds,
              optionNames: options.map((o) => o.name),
              price,
              qty: 1,
            },
          ],
    );
  }

  function change(key: string, by: number) {
    setRequestId(null);
    setCart((c) =>
      c.flatMap((l) => {
        if (l.key !== key) return [l];
        const qty = Math.min(20, l.qty + by);
        return qty > 0 ? [{ ...l, qty }] : [];
      }),
    );
  }

  async function send() {
    setBusy(true);
    setProblem(null);
    const id = requestId ?? crypto.randomUUID();
    setRequestId(id);
    try {
      const res = await fetch(`${URL_}/requests`, {
        method: 'POST',
        headers: { ...headers(), 'content-type': 'application/json' },
        credentials: 'omit',
        body: JSON.stringify({
          id,
          ...(note.trim() ? { note: note.trim() } : {}),
          lines: cart.map((l) => ({ itemId: l.itemId, qty: l.qty, optionIds: l.optionIds })),
        }),
      });
      if (res.ok) {
        const body = (await res.json()) as { id: string; status: string };
        setSent(body);
        setCart([]);
        setNote('');
        setRequestId(null);
      } else {
        const { code } = (await res.json().catch(() => ({}))) as { code?: string };
        setProblem(
          PROBLEMS[code ?? ''] ??
            (res.status === 429 ? 'محاولات كثيرة. حاول بعد دقيقة.' : 'تعذر إرسال الطلب.'),
        );
      }
    } catch {
      setProblem('تعذر الاتصال. حاول مرة أخرى.');
    }
    setBusy(false);
  }

  if (!data) {
    return (
      <main className="t-panel t-panel-b">
        <p>
          {state === 'loading'
            ? 'جارٍ التحميل…'
            : state === 'gone'
              ? PROBLEMS.QR_LINK_NOT_FOUND
              : 'تعذر الاتصال. أعد تحميل الصفحة.'}
        </p>
      </main>
    );
  }

  const groupsOf = (item: Item) => data.groups.filter((g) => item.groupIds.includes(g.id));
  const chosen = choosing ? groupsOf(choosing.item) : [];
  const complete = chosen.every((g) => {
    const n = g.options.filter((o) => choosing!.picked.includes(o.id)).length;
    return n >= g.minChoices && n <= g.maxChoices;
  });
  const total = cart.reduce((sum, l) => add(sum, mul(l.price, String(l.qty))), '0');
  const beforeTax = data.sections.some((s) => s.items.some((i) => !i.withTax));

  return (
    <main className="t-panel t-panel-b">
      <h1>{data.company}</h1>
      <p>
        طاولة <b>{data.table}</b>
        {beforeTax ? <span className="t-muted"> · الأسعار لا تشمل الضريبة</span> : null}
      </p>
      {sent ? (
        <p role="status">
          <b>{STATUS[sent.status] ?? sent.status}</b>
        </p>
      ) : null}
      {data.sections.map((s) => (
        <section key={s.id} aria-label={s.name}>
          <h2>{s.name}</h2>
          <ul className="t-list">
            {s.items.map((i) => (
              <li key={i.itemId} className="t-list-row">
                <span className="rs-grow">
                  <b>{i.name}</b> <span className="t-num">{formatAmount(i.price ?? '0')}</span>
                </span>
                <button
                  type="button"
                  className="t-btn t-btn-secondary"
                  aria-label={`إضافة ${i.name}`}
                  onClick={() =>
                    groupsOf(i).length ? setChoosing({ item: i, picked: [] }) : put(i, [])
                  }
                >
                  إضافة
                </button>
              </li>
            ))}
          </ul>
          {choosing && s.items.includes(choosing.item) ? (
            <fieldset className="t-panel t-panel-b">
              <legend>{choosing.item.name}</legend>
              {chosen.map((g) => (
                <div key={g.id}>
                  <b>{g.name}</b>
                  {g.options.map((o) => (
                    <label key={o.id} className="t-check">
                      <input
                        type={g.maxChoices === 1 ? 'radio' : 'checkbox'}
                        name={g.id}
                        checked={choosing.picked.includes(o.id)}
                        onChange={(e) => {
                          const others =
                            g.maxChoices === 1
                              ? choosing.picked.filter((id) => !g.options.some((x) => x.id === id))
                              : choosing.picked.filter((id) => id !== o.id);
                          setChoosing({
                            ...choosing,
                            picked: e.target.checked ? [...others, o.id] : others,
                          });
                        }}
                      />
                      {o.name}
                      {o.price ? <span className="t-num"> +{formatAmount(o.price)}</span> : null}
                    </label>
                  ))}
                </div>
              ))}
              <button
                type="button"
                className="t-btn t-btn-primary"
                disabled={!complete}
                onClick={() => {
                  put(choosing.item, choosing.picked);
                  setChoosing(null);
                }}
              >
                أضف إلى الطلب
              </button>
              <button type="button" className="t-btn t-btn-ghost" onClick={() => setChoosing(null)}>
                تراجع
              </button>
            </fieldset>
          ) : null}
        </section>
      ))}
      {cart.length ? (
        <section aria-label="طلبك">
          <h2>طلبك</h2>
          <ul className="t-list">
            {cart.map((l) => (
              <li key={l.key} className="t-list-row">
                <span className="rs-grow">
                  <b>{l.name}</b>
                  {l.optionNames.length ? (
                    <span className="t-muted"> {l.optionNames.join('، ')}</span>
                  ) : null}
                </span>
                <button
                  type="button"
                  className="t-btn t-btn-ghost"
                  aria-label={`إنقاص ${l.name}`}
                  onClick={() => change(l.key, -1)}
                >
                  −
                </button>
                <span className="t-num">{l.qty}</span>
                <button
                  type="button"
                  className="t-btn t-btn-ghost"
                  aria-label={`زيادة ${l.name}`}
                  onClick={() => change(l.key, 1)}
                >
                  +
                </button>
              </li>
            ))}
          </ul>
          <p>
            التقدير: <b className="t-num">{formatAmount(total)}</b>
          </p>
          <label className="t-field">
            <span>ملاحظة للنادل</span>
            <input
              className="t-input"
              maxLength={300}
              value={note}
              onChange={(e) => {
                setNote(e.target.value);
                setRequestId(null);
              }}
            />
          </label>
          {problem ? (
            <p className="t-error" role="alert">
              {problem}
            </p>
          ) : null}
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={busy}
            onClick={() => void send()}
          >
            إرسال الطلب
          </button>
        </section>
      ) : problem ? (
        <p className="t-error" role="alert">
          {problem}
        </p>
      ) : null}
    </main>
  );
}

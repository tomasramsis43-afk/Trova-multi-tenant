'use client';

import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { latin, Messages, useAction, useLoad } from '../sales/common';
import { Alert, Empty, Loading } from '../ui';
import { ETA } from './data';
import { stack } from './parts';
import { tr, trx, nameOf } from '../../lib/i18n';

interface Codes {
  items: {
    id: string;
    sku: string;
    nameAr: string;
    baseUnit: string;
    etaCodeType: 'GS1' | 'EGS' | null;
    etaCode: string | null;
    etaUnit: string | null;
  }[];
  taxCodes: {
    id: string;
    code: string;
    nameAr: string;
    category: 'Z' | 'E' | 'O';
    etaSubtype: string | null;
  }[];
  branches: { id: string; code: string; nameAr: string; etaCode: string | null }[];
}

/** The authority's unit codes that a shop or a service company meets. */
const UNIT: Record<string, string> = {
  EA: 'وحدة / قطعة',
  C62: 'وحدة نشاط',
  KGM: 'كيلوجرام',
  GRM: 'جرام',
  TNE: 'طن',
  LTR: 'لتر',
  M: 'متر',
  MTK: 'متر مربع',
  BOX: 'صندوق',
  CT: 'كرتونة',
  PK: 'عبوة',
  HUR: 'ساعة',
  DAY: 'يوم',
  MON: 'شهر',
};
const SUBTYPE: Record<string, string> = {
  V001: 'تصدير للخارج',
  V002: 'تصدير لمناطق حرة وأخرى',
  V003: 'سلعة أو خدمة معفاة',
  V004: 'سلعة أو خدمة غير خاضعة للضريبة',
  V005: 'إعفاء دبلوماسيين وقنصليات وسفارات',
  V006: 'إعفاء الدفاع والأمن القومي',
  V007: 'إعفاء اتفاقيات',
  V008: 'إعفاءات خاصة وأخرى',
};

type ItemEdit = { codeType: 'GS1' | 'EGS'; code: string; unit: string };
const codeOk = (e: ItemEdit) =>
  Boolean(e.unit) &&
  (e.codeType === 'GS1'
    ? /^\d{8,14}$/.test(e.code)
    : e.code.length <= 100 && /^EG-\d{9}-[0-9A-Za-z._/-]+$/.test(e.code));

/** The authority's codes for items, untaxed supplies and branches, filled in place. */
export function EtaCodes({ onSaved }: { onSaved: () => void }) {
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [missing, setMissing] = useState(true);
  useEffect(() => {
    const t = setTimeout(() => setSearch(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const query = new URLSearchParams({ missing: missing ? '1' : '0' });
  if (search) query.set('search', search);
  const list = useLoad(() => api<Codes>(`${ETA.base}/codes?${query}`), `codes:${query}`);
  const [edits, setEdits] = useState<Record<string, ItemEdit>>({});
  const { busy, error, notice, run } = useAction();

  const itemOf = (i: Codes['items'][number]): ItemEdit =>
    edits[i.id] ?? {
      codeType: i.etaCodeType ?? 'EGS',
      code: i.etaCode ?? '',
      unit: i.etaUnit ?? '',
    };
  const changed = Object.entries(edits);
  const wrong = changed.some(([, e]) => !codeOk(e));

  async function save(body: object, done: () => void = () => undefined) {
    const ok = await run(async () => {
      await api(`${ETA.base}/codes`, { method: 'PUT', body });
      return tr('حُفظت الأكواد.');
    });
    if (ok) {
      done();
      onSaved();
    }
    list.reload();
  }

  return (
    <section className="t-panel">
      <div className="t-panel-h t-row">
        <b>{tr('أكواد المصلحة')}</b>
        <button
          type="button"
          className="t-btn t-btn-primary t-push"
          disabled={busy || !changed.length || wrong}
          onClick={() =>
            void save({ items: changed.map(([id, e]) => ({ id, ...e })) }, () => setEdits({}))
          }
        >
          {tr('حفظ أكواد الأصناف')}
          {changed.length ? ` (${changed.length})` : ''}
        </button>
      </div>
      <div className="t-panel-b" style={stack}>
        <Messages error={error} notice={notice} />
        <p className="t-muted" style={{ margin: 0 }}>
          {trx(
            'سجّل الكود أولًا في بوابة المصلحة. كود EGS يبدأ بـ {prefix} ثم رقم التسجيل، وكود GS1 هو رقم الباركود الدولي.',
            {
              prefix: <span dir="ltr">EG-</span>,
            },
          )}
        </p>
        <div className="t-row">
          <input
            className="t-input"
            style={{ maxWidth: 260 }}
            type="search"
            aria-label={tr('بحث في الأصناف')}
            placeholder={tr('بحث بالرمز أو الاسم')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <label className="t-row">
            <input
              type="checkbox"
              checked={missing}
              onChange={(e) => setMissing(e.target.checked)}
            />
            {tr('بدون كود فقط')}
          </label>
        </div>
      </div>
      {!list.data ? (
        list.error ? (
          <Alert tone="bad" title={list.error} />
        ) : (
          <Loading />
        )
      ) : (
        <>
          {list.data.items.length === 0 ? (
            <Empty title={missing ? tr('كل الأصناف لها أكواد') : tr('لا توجد أصناف')} icon="info" />
          ) : (
            <div className="t-tablewrap">
              <table className="t-table">
                <thead>
                  <tr>
                    <th>{tr('الصنف')}</th>
                    <th>{tr('نوع الكود')}</th>
                    <th>{tr('الكود')}</th>
                    <th>{tr('الوحدة')}</th>
                  </tr>
                </thead>
                <tbody>
                  {list.data.items.map((i) => {
                    const v = itemOf(i);
                    const set = (patch: Partial<ItemEdit>) =>
                      setEdits((all) => ({ ...all, [i.id]: { ...v, ...patch } }));
                    return (
                      <tr key={i.id}>
                        <td>
                          <span className="t-num">{i.sku}</span> {nameOf(i)}
                          <span className="t-sub">{i.baseUnit}</span>
                        </td>
                        <td>
                          <select
                            className="t-select"
                            aria-label={tr('نوع كود {sku}', { sku: i.sku })}
                            value={v.codeType}
                            onChange={(e) =>
                              set({ codeType: e.target.value as ItemEdit['codeType'] })
                            }
                          >
                            <option value="EGS">EGS</option>
                            <option value="GS1">GS1</option>
                          </select>
                        </td>
                        <td>
                          <input
                            className="t-input"
                            dir="ltr"
                            aria-label={tr('كود {sku}', { sku: i.sku })}
                            aria-invalid={Boolean(edits[i.id]) && !codeOk({ ...v, unit: 'EA' })}
                            maxLength={100}
                            value={v.code}
                            onChange={(e) => set({ code: latin(e.target.value).trim() })}
                          />
                        </td>
                        <td>
                          <select
                            className="t-select"
                            aria-label={tr('وحدة {sku}', { sku: i.sku })}
                            value={v.unit}
                            onChange={(e) => set({ unit: e.target.value })}
                          >
                            <option value="">{tr('اختر')}</option>
                            {Object.entries(UNIT).map(([k, name]) => (
                              <option key={k} value={k}>
                                {tr(name)}
                              </option>
                            ))}
                          </select>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <div className="t-panel-b" style={stack}>
            {list.data.taxCodes.map((t) => (
              <label key={t.id} className="t-row">
                <span>
                  {trx('سبب عدم خضوع {code} {name}', {
                    code: <span className="t-num">{t.code}</span>,
                    name: nameOf(t),
                  })}
                </span>
                <select
                  className="t-select"
                  style={{ width: 'auto' }}
                  value={t.etaSubtype ?? ''}
                  disabled={busy}
                  onChange={(e) =>
                    void save({ taxCodes: [{ id: t.id, subtype: e.target.value || null }] })
                  }
                >
                  <option value="">
                    {t.category === 'O'
                      ? tr('تلقائي: {reason}', { reason: tr(SUBTYPE.V004!) })
                      : tr('غير محدد')}
                  </option>
                  {Object.entries(SUBTYPE).map(([k, name]) => (
                    <option key={k} value={k}>
                      {tr(name)}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            {list.data.branches.map((b) => (
              <BranchCode
                key={b.id}
                branch={b}
                busy={busy}
                onSave={(code) => void save({ branches: [{ id: b.id, code }] })}
              />
            ))}
          </div>
        </>
      )}
    </section>
  );
}

function BranchCode({
  branch,
  busy,
  onSave,
}: {
  branch: Codes['branches'][number];
  busy: boolean;
  onSave: (code: string | null) => void;
}) {
  const [code, setCode] = useState(branch.etaCode ?? '');
  const ok = /^\d{0,10}$/.test(code);
  return (
    <div className="t-row">
      <label className="t-row">
        <span>{tr('كود الفرع «{name}» في البطاقة الضريبية', { name: nameOf(branch) })}</span>
        <input
          className="t-input"
          style={{ width: 110 }}
          dir="ltr"
          inputMode="numeric"
          placeholder="0"
          aria-invalid={!ok}
          value={code}
          onChange={(e) => setCode(latin(e.target.value).trim())}
        />
      </label>
      {code === (branch.etaCode ?? '') ? null : (
        <button
          type="button"
          className="t-btn t-btn-secondary t-btn-sm"
          disabled={busy || !ok}
          onClick={() => onSave(code || null)}
        >
          {tr('حفظ')}
        </button>
      )}
    </div>
  );
}

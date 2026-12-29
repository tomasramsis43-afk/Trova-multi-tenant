'use client';

import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { commandAllowed, parseCommand, type Command, type Figure } from '../../lib/commands';
import { currencyLabel, formatAmount, formatDate } from '../../lib/format';
import { today } from '../../lib/ledger';
import { can, normalize, type Access } from '../../lib/nav';
import type { Summary } from '../home/figures';
import { CUSTOMERS, type Customer, type ListRow } from '../sales/data';
import { tr } from '../../lib/i18n';

export interface CommandOption {
  label: string;
  /** A second, quieter line. */
  hint?: string;
  href: string;
}

export interface Commands {
  options: CommandOption[];
  /** Said politely under the list: searching, nothing found, more than shown. */
  status: string;
  /** Whether Enter may take the first option without the user choosing it. */
  preselect: boolean;
}

const SHOWN = 4;
const NONE: Commands = { options: [], status: '', preselect: false };

interface Party {
  id: string;
  code: string;
  nameAr: string;
  kind: 'customer' | 'supplier';
}

const DOC = {
  invoice: { label: 'فاتورة جديدة', href: '/sales/invoices/new' },
  quote: { label: 'عرض سعر جديد', href: '/sales/orders/new?kind=quote' },
  order: { label: 'أمر بيع جديد', href: '/sales/orders/new?kind=order' },
};

const withQuery = (href: string, params: Record<string, string | undefined>) => {
  const q = new URLSearchParams(
    Object.entries(params).filter((e): e is [string, string] => Boolean(e[1])),
  ).toString();
  return q ? `${href}${href.includes('?') ? '&' : '?'}${q}` : href;
};

const matches = (row: { code: string; nameAr: string }, name: string) => {
  const hay = normalize(`${row.code} ${row.nameAr}`);
  return normalize(name)
    .split(' ')
    .every((w) => hay.includes(w));
};

/**
 * The server searches the text as typed. When it finds nothing, the spelling may differ
 * (ة for ه, أ for ا), so the first 200 are compared here the folded way.
 */
async function findCustomers(name: string, alt?: string): Promise<Customer[]> {
  const get = (q?: string) =>
    api<Customer[]>(`${CUSTOMERS}?${new URLSearchParams({ limit: '200', ...(q ? { q } : {}) })}`);
  let rows = await get(name);
  if (rows.length === 0) {
    const all = await get();
    rows = all.filter((c) => matches(c, name));
    if (rows.length === 0 && alt) rows = all.filter((c) => matches(c, alt));
  }
  return rows;
}

async function findParties(name: string, alt?: string, only?: Party['kind']): Promise<Party[]> {
  const kinds = only ? [only] : (['customer', 'supplier'] as const);
  const lists = await Promise.all(
    kinds.map(async (kind) =>
      (await api<Omit<Party, 'kind'>[]>(`/v1/accounting/reports/parties?party=${kind}`)).map(
        (p) => ({ ...p, kind }),
      ),
    ),
  );
  const all = lists.flat();
  const found = all.filter((p) => matches(p, name));
  return found.length || !alt ? found : all.filter((p) => matches(p, alt));
}

function figureSentence(figure: Figure, s: Summary & { currency?: string }, currency: string) {
  const value = s[figure] as string | null;
  if (value === null || value === undefined) return tr('لا يتوفر هذا الرقم الآن');
  const money = `${formatAmount(value)} ${currencyLabel(currency)}`;
  return {
    salesToday: tr('مبيعات اليوم {money}', { money }),
    salesMonth: tr('مبيعات هذا الشهر {money}', { money }),
    profitMonth: tr('ربح مبيعات هذا الشهر {money}', { money }),
    cash: tr('في الصندوق والبنك {money}', { money }),
    receivable: tr('مستحق على العملاء {money}', { money }),
    payable: tr('مستحق للموردين {money}', { money }),
  }[figure];
}

function figureHref(figure: Figure): string {
  const to = today();
  const report = '/accounting/reports';
  if (figure === 'cash') return `${report}?tab=cash`;
  if (figure === 'receivable') return `${report}?tab=aging&party=customer`;
  if (figure === 'payable') return `${report}?tab=aging&party=supplier`;
  const from = figure === 'salesToday' ? to : `${to.slice(0, 8)}01`;
  return `${report}?tab=sales&from=${from}&to=${to}`;
}

/** The option that opens the screen with nothing filled in. */
function plain(command: Command): CommandOption {
  switch (command.kind) {
    case 'new':
      return { label: tr(DOC[command.doc].label), href: DOC[command.doc].href };
    case 'receipt':
      return {
        label: command.amount
          ? tr('سند قبض جديد بمبلغ {amount}', { amount: formatAmount(command.amount) })
          : tr('سند قبض جديد'),
        href: withQuery('/sales/receipts/new', { amount: command.amount }),
      };
    case 'statement':
      return { label: tr('تقرير كشف الحساب'), href: '/accounting/reports?tab=statement' };
    case 'overdue':
      return { label: tr('الفواتير المتأخرة'), href: '/sales/invoices?view=overdue' };
    case 'figure':
      return { label: tr('التقارير المالية'), href: figureHref(command.figure) };
    default:
      return { label: tr('كل فواتير المبيعات'), href: '/sales/invoices?view=all' };
  }
}

/** Whether the command has anything to ask the server. */
function needsServer(command: Command, access: Access): boolean {
  if (command.kind === 'figure' || command.kind === 'number') return true;
  if (command.kind === 'overdue' || !command.name) return false;
  // Without the right to see customers, only the empty screen is offered.
  return command.kind === 'statement' || can(access, 'sales.customers.view');
}

async function answer(command: Command, access: Access): Promise<Commands> {
  const currency = access.company.baseCurrency;
  if (command.kind === 'figure') {
    const s = await api<Summary>(`/v1/accounting/reports/summary?date=${today()}`);
    return {
      options: [
        {
          label: figureSentence(command.figure, s, currency),
          hint: tr('افتح التقرير'),
          href: figureHref(command.figure),
        },
      ],
      status: '',
      preselect: true,
    };
  }
  if (command.kind === 'number') {
    const rows = await api<ListRow[]>(
      `/v1/sales/invoices?${new URLSearchParams({ number: command.number, limit: '20' })}`,
    );
    const digits = (n: string) => Number(/\d+$/.exec(n)?.[0] ?? NaN);
    const exact = rows.filter((r) => digits(r.number ?? '') === digits(command.number));
    const ordered = [...exact, ...rows.filter((r) => !exact.includes(r))];
    if (!ordered.length) {
      return {
        options: [plain(command)],
        status: tr('لا توجد فاتورة برقم {number}.', { number: command.number }),
        preselect: false,
      };
    }
    return {
      options: ordered.slice(0, SHOWN).map((r) => ({
        label: tr('افتح الفاتورة {number}', { number: r.number ?? '' }),
        hint: `${formatDate(r.date)} · ${formatAmount(r.total)} ${currencyLabel(currency)}`,
        href: `/sales/invoices/${r.id}`,
      })),
      status: ordered.length > SHOWN ? tr('توجد أرقام أخرى، اكتب الرقم كاملًا.') : '',
      preselect: exact.length === 1 || ordered.length === 1,
    };
  }
  if (command.kind === 'overdue' || !command.name) return NONE;
  const { name, alt } = command;
  let options: CommandOption[];
  if (command.kind === 'statement') {
    options = (await findParties(name, alt, command.party)).map((p) => ({
      label: tr('كشف حساب {name}', { name: p.nameAr }),
      hint: `${p.kind === 'customer' ? tr('عميل') : tr('مورد')} ${p.code}`,
      href: withQuery('/accounting/reports?tab=statement', { party: p.kind, partyId: p.id }),
    }));
  } else {
    let rows = await findCustomers(name, alt);
    // A stopped customer gets no new documents; old ones are still listed and paid.
    if (command.kind === 'new') rows = rows.filter((c) => c.isActive);
    options = rows.map((c) => {
      const hint = c.code;
      if (command.kind === 'new') {
        const doc = DOC[command.doc];
        return {
          label: `${tr(doc.label)}: ${c.nameAr}`,
          hint,
          href: withQuery(doc.href, { customer: c.id }),
        };
      }
      if (command.kind === 'receipt') {
        const { amount } = command;
        return {
          label: amount
            ? tr('سند قبض {amount} من {name}', { amount: formatAmount(amount), name: c.nameAr })
            : tr('سند قبض جديد: {name}', { name: c.nameAr }),
          hint,
          href: withQuery('/sales/receipts/new', { customer: c.id, amount }),
        };
      }
      return {
        label: tr('فواتير {name}', { name: c.nameAr }),
        hint,
        href: withQuery('/sales/invoices?view=all', { customer: c.id }),
      };
    });
  }
  if (!options.length) {
    const who = command.kind === 'statement' ? tr('عميل أو مورد') : tr('عميل');
    return {
      options: [plain(command)],
      status: tr('لا يوجد {who} باسم «{name}».', { who, name }),
      preselect: true,
    };
  }
  return {
    options: options.slice(0, SHOWN),
    status:
      options.length > SHOWN
        ? tr('يوجد غيرهم، اكتب الاسم أوضح.')
        : options.length > 1
          ? tr('أكثر من نتيجة، اختر واحدة.')
          : '',
    preselect: options.length === 1,
  };
}

/** What the typed text can do for this user. Nothing is asked of the server otherwise. */
export function useCommands(text: string, open: boolean, access: Access | null): Commands {
  const parsed = open ? parseCommand(text) : null;
  const command = parsed && commandAllowed(parsed, access) ? parsed : null;
  const asks = Boolean(command && needsServer(command, access!));
  const key = asks ? `${access!.companyId}|${JSON.stringify(command)}` : '';
  const [result, setResult] = useState<{ key: string; value: Commands } | null>(null);

  useEffect(() => {
    setResult(null);
    if (!key) return;
    let stale = false;
    const timer = setTimeout(() => {
      answer(command!, access!)
        .catch((): Commands => ({
          options: [plain(command!)],
          status: tr('تعذر البحث الآن.'),
          preselect: false,
        }))
        .then((value) => !stale && setResult({ key, value }));
    }, 250);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
    // The key holds everything the answer is made from.
  }, [key]);

  if (!command) return NONE;
  if (!asks) return { options: [plain(command)], status: '', preselect: true };
  if (result?.key !== key) return { options: [], status: tr('نبحث…'), preselect: false };
  return result.value;
}

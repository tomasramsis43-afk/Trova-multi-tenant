import type { TenantTx } from '@trova/db';
import { add, roundToCurrency, sub } from '@trova/money';

export interface VatRow {
  /** S, Z, E or O, as on the tax code. */
  category: string;
  rate: string;
  net: string;
  tax: string;
}

export interface VatSide {
  rows: VatRow[];
  net: string;
  tax: string;
  /** What the VAT account moved by beyond these documents: journals, assets, reversals. */
  other: string;
  /** What the books say for the period: tax plus other. */
  ledger: string;
}

type Raw = { category: string; rate: string; net: string; tax: string };

/**
 * The figures for a VAT return, from posted documents, checked against the VAT accounts.
 * Sales: invoices and debit notes less credit notes. Purchases: invoices less returns.
 */
export async function vatReturn(tx: TenantTx, from: Date, to: Date, currency: string) {
  const sales = await tx.$queryRaw<Raw[]>`
    SELECT category, rate::text AS rate, sum(net)::text AS net, sum(tax)::text AS tax FROM (
      SELECT c.category, l.tax_rate AS rate, l.net, l.tax
        FROM sales_invoice_lines l
        JOIN sales_invoices d ON d.id = l.invoice_id
        JOIN tax_codes c ON c.id = l.tax_code_id
       WHERE d.status = 'posted' AND d.date BETWEEN ${from}::date AND ${to}::date
      UNION ALL
      SELECT c.category, l.tax_rate, -r.net, -r.tax
        FROM sales_credit_note_lines r
        JOIN sales_credit_notes n ON n.id = r.credit_note_id
        JOIN sales_invoice_lines l ON l.invoice_id = n.invoice_id AND l.line_no = r.invoice_line_no
        JOIN tax_codes c ON c.id = l.tax_code_id
       WHERE n.status = 'posted' AND n.date BETWEEN ${from}::date AND ${to}::date
    ) x GROUP BY category, rate ORDER BY category, rate`;
  const purchases = await tx.$queryRaw<Raw[]>`
    SELECT category, rate::text AS rate, sum(net)::text AS net, sum(tax)::text AS tax FROM (
      SELECT c.category, l.tax_rate AS rate, l.net, l.tax
        FROM purchase_invoice_lines l
        JOIN purchase_invoices d ON d.id = l.invoice_id
        JOIN tax_codes c ON c.id = l.tax_code_id
       WHERE d.status = 'posted' AND d.date BETWEEN ${from}::date AND ${to}::date
      UNION ALL
      SELECT c.category, l.tax_rate, -r.net, -r.tax
        FROM purchase_return_lines r
        JOIN purchase_returns n ON n.id = r.return_id
        JOIN purchase_invoice_lines l ON l.invoice_id = n.invoice_id AND l.line_no = r.invoice_line_no
        JOIN tax_codes c ON c.id = l.tax_code_id
       WHERE n.status = 'posted' AND n.date BETWEEN ${from}::date AND ${to}::date
    ) x GROUP BY category, rate ORDER BY category, rate`;
  // Output tax sits as a credit, input tax as a debit.
  const moved = await tx.$queryRaw<{ kind: string; v: string }[]>`
    SELECT a.control_kind AS kind,
           sum(CASE a.control_kind WHEN 'vat_output' THEN l.credit_base - l.debit_base
                                   ELSE l.debit_base - l.credit_base END)::text AS v
      FROM journal_lines l
      JOIN journal_entries e ON e.id = l.entry_id
      JOIN accounts a ON a.id = l.account_id
     WHERE e.status IN ('posted', 'reversed') AND e.source_type <> 'year_close'
       AND e.date BETWEEN ${from}::date AND ${to}::date
       AND a.control_kind IN ('vat_output', 'vat_input')
     GROUP BY a.control_kind`;

  const r = (v: string) => roundToCurrency(v, currency);
  const side = (rows: Raw[], kind: string): VatSide => {
    const net = add('0', ...rows.map((x) => x.net));
    const tax = add('0', ...rows.map((x) => x.tax));
    const ledger = moved.find((m) => m.kind === kind)?.v ?? '0';
    return {
      rows: rows.map((x) => ({
        category: x.category,
        rate: x.rate.replace(/\.?0+$/, ''),
        net: r(x.net),
        tax: r(x.tax),
      })),
      net: r(net),
      tax: r(tax),
      other: r(sub(ledger, tax)),
      ledger: r(ledger),
    };
  };
  const out = side(sales, 'vat_output');
  const input = side(purchases, 'vat_input');
  return { sales: out, purchases: input, due: r(sub(out.ledger, input.ledger)) };
}

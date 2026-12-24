import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SOURCE_TYPE } from '../lib/labels';

const API = resolve(dirname(expect.getState().testPath!), '../../api/src');

/** Every kind of document the server writes a journal entry for, read from its source. */
function journalSources(): string[] {
  const files = readdirSync(API, { recursive: true, encoding: 'utf8' }).filter((f) =>
    f.endsWith('.ts'),
  );
  const text = files.map((f) => readFileSync(`${API}/${f}`, 'utf8')).join('\n');
  const found = text.matchAll(
    /'((?:sales|purchases|inventory|payroll|pos|fixed_assets|maintenance|manufacturing)\.(?:invoice|credit_note|receipt|payment|return|adjustment|run|loan_repayment|loan|refund|cash_difference|cash_move|order|parts|acquisition|depreciation|disposal)(?:_reversal)?)'/g,
  );
  // These two are document types that never reach the journal under this name.
  const notEntries = new Set(['sales.order', 'purchases.order']);
  return [...new Set([...found].map((m) => m[1]!))].filter((k) => !notEntries.has(k)).sort();
}

describe('journal entry sources', () => {
  it('all have an Arabic name, so the list never shows a code', () => {
    const sources = journalSources();
    expect(sources).toContain('sales.receipt');
    expect(sources.filter((k) => !SOURCE_TYPE[k])).toEqual([]);
  });
});

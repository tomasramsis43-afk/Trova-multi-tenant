import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { buildExport, csvCell } from '../lib/export';

describe('company export', () => {
  it('quotes commas and stops a name from running as a formula', () => {
    expect(csvCell(null)).toBe('');
    expect(csvCell('-12.50')).toBe('-12.50');
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('@a')).toBe("'@a");
    expect(csvCell('x;=1+1')).toBe("x;'=1+1");
    expect(csvCell('شركة, فرع')).toBe('"شركة, فرع"');
  });

  it('reads every page of every table into one zip', async () => {
    const asked: string[] = [];
    const replies: Record<string, unknown> = {
      '/v1/company/export': { tables: ['branches'] },
      '/v1/company/export/branches': { columns: ['code'], rows: [['A']], next: '["1"]' },
      '/v1/company/export/branches?after=%5B%221%22%5D': {
        columns: ['code'],
        rows: [['B']],
        next: null,
      },
    };
    const zip = await buildExport(
      async <T>(path: string) => {
        asked.push(path);
        return replies[path] as T;
      },
      () => {},
    );
    expect(asked).toHaveLength(3);
    expect(strFromU8(unzipSync(zip)['branches.csv']!, true)).toContain('code\r\nA\r\nB\r\n');
  });
});

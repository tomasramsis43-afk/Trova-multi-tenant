import { describe, expect, it } from 'vitest';
import { PERMISSION_KEYS, readsAll } from '../src/authz/permissions.js';

describe('who reads everything (auditor, support visit)', () => {
  it('never reads patients or their records', () => {
    const keys = [...PERMISSION_KEYS].filter(readsAll);
    expect(keys.filter((k) => k.startsWith('clinic.'))).toEqual([]);
    expect(keys).toContain('sales.invoices.view');
  });
});

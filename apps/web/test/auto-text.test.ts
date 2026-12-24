import { describe, expect, it } from 'vitest';
import { autoText } from '../lib/auto-text';

describe('autoText', () => {
  it('words the descriptions the server writes itself', () => {
    expect(autoText('Receipt')).toBe('سند قبض');
    expect(autoText('Payroll 2026-11')).toBe('رواتب 2026-11');
    expect(autoText('Reversal of JV-HQ-2026-000001')).toBe('عكس JV-HQ-2026-000001');
  });
  it("leaves the user's own text alone", () => {
    expect(autoText('دفعة أولى')).toBe('دفعة أولى');
    expect(autoText('constructor')).toBe('constructor');
    expect(autoText(null)).toBe('');
  });
});

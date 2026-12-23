import { describe, expect, it } from 'vitest';
import { lineWidth, nextText, openSentence, orderLeads, waitingSentence } from '../lib/leads';

describe('the sentences', () => {
  it('counts who waits today with Arabic agreement', () => {
    expect([0, 1, 2, 3, 10, 11, 100, 103].map((n) => waitingSentence(n))).toEqual([
      'لا شيء متأخر اليوم',
      'فرصة واحدة تنتظرك اليوم',
      'فرصتان تنتظرانك اليوم',
      '3 فرص تنتظرك اليوم',
      '10 فرص تنتظرك اليوم',
      '11 فرصة تنتظرك اليوم',
      '100 فرصة تنتظرك اليوم',
      '103 فرص تنتظرك اليوم',
    ]);
  });

  it('states no exact count for a cut list', () => {
    expect(waitingSentence(0, true)).toBe('فرصك المفتوحة');
    expect(waitingSentence(3, true)).toBe('على الأقل 3 فرص تنتظرك اليوم');
  });

  it('sums up what is open', () => {
    expect(openSentence(0, null)).toBe('لا توجد فرص مفتوحة.');
    expect(openSentence(1, null)).toBe('فرصة مفتوحة واحدة.');
    expect(openSentence(2, null)).toBe('فرصتان مفتوحتان.');
    expect(openSentence(6, '10.00 ر.س')).toBe('6 فرص مفتوحة بقيمة 10.00 ر.س.');
    expect(openSentence(200, null)).toBe('200 فرصة مفتوحة.');
  });

  it('words the next step', () => {
    const at = (kind: 'call' | 'task' | 'meeting', dueDate: string) =>
      nextText({ kind, dueDate }, '2026-12-23');
    expect(at('call', '2026-12-21')).toBe('اتصال متأخر يومين');
    expect(at('task', '2026-12-22')).toBe('مهمة متأخرة يومًا');
    expect(at('meeting', '2026-12-23')).toBe('اجتماع اليوم');
    expect(at('call', '2026-12-24')).toBe('اتصال غدًا');
    expect(at('task', '2026-12-29')).toBe('مهمة بعد 6 أيام');
    expect(nextText(null, '2026-12-23')).toBe('بلا متابعة قادمة');
  });
});

it('puts late first, then today, then by date, then no follow-up', () => {
  const lead = (id: string, dueDate: string | null) => ({
    id,
    next: dueDate ? { dueDate } : null,
  });
  const rows = [
    lead('none', null),
    lead('later', '2027-01-02'),
    lead('today', '2026-12-23'),
    lead('late', '2026-12-20'),
    lead('tomorrow', '2026-12-24'),
  ];
  expect(orderLeads(rows).map((r) => r.id)).toEqual(['late', 'today', 'tomorrow', 'later', 'none']);
});

it('draws the line 3 to 14 thick, next to the largest amount', () => {
  expect(lineWidth(null, 1000)).toBe(3);
  expect(lineWidth('0', 0)).toBe(3);
  expect(lineWidth('1000', 1000)).toBe(14);
  expect(lineWidth('500', 1000)).toBe(8.5);
});

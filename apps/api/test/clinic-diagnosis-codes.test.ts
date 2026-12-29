import { describe, expect, it } from 'vitest';
import { builtIn, isCode, normaliseCode, searchBuiltIn } from '../src/clinic/diagnosis-codes.js';
import { BUILT_IN } from '../src/clinic/diagnosis-list.js';

describe('diagnosis codes', () => {
  it('reads a code however a file or a keyboard writes it', () => {
    for (const [typed, code] of [
      ['e119', 'E11.9'],
      [' E11.9 ', 'E11.9'],
      ['E١١٩', 'E11.9'],
      ['\u200Fi10', 'I10'],
      ['S52500A', 'S52.500A'],
      ['s5250', 'S52.50'],
    ]) {
      expect(normaliseCode(typed!)).toBe(code);
    }
    for (const ok of ['I10', 'E11.9', 'U07.1', 'Z00.0', 'M80.0001']) expect(isCode(ok)).toBe(true);
    for (const bad of ['', '10I', 'E1', 'E11.', 'E11 .9', 'E11.99999', 'ضغط']) {
      expect([bad, isCode(bad)]).toEqual([bad, false]);
    }
  });

  it('ships a short list: well formed, once each, named in both languages', () => {
    expect(BUILT_IN.length).toBeGreaterThan(200);
    expect(BUILT_IN.length).toBeLessThan(400);
    expect(builtIn.size).toBe(BUILT_IN.length);
    for (const [code, ar, en] of BUILT_IN) {
      expect([code, isCode(code)]).toEqual([code, true]);
      expect(ar).toMatch(/[\u0621-\u064A]/);
      expect(en).toMatch(/[A-Za-z]/);
    }
  });

  it('finds by the start of a code, and by either name without minding Arabic spelling', () => {
    expect(searchBuiltIn('e11').map((c) => c.code)).toContain('E11.9');
    expect(searchBuiltIn('e119').map((c) => c.code)).toEqual(['E11.9']);
    // Hamza, taa marbuta and marks are as typed by whoever is in a hurry.
    expect(searchBuiltIn('ارتفاع ضغط الدم الاساسى').map((c) => c.code)).toEqual(['I10']);
    expect(searchBuiltIn('الزائده').map((c) => c.code)).toContain('K35.8');
    expect(searchBuiltIn('ASTHMA').map((c) => c.code)).toContain('J45.9');
    // The words in any order, without the ones between them.
    expect(searchBuiltIn('سكري النوع الثاني').map((c) => c.code)).toContain('E11.9');
    expect(searchBuiltIn('  ')).toEqual([]);
  });
});

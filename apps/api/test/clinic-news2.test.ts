import { describe, expect, it } from 'vitest';
import { news2, type NewsInput } from '../src/clinic/news2.js';

const WELL: NewsInput = {
  respiration: 16,
  oxygen: 98,
  onOxygen: false,
  bpSystolic: 120,
  pulse: 70,
  consciousness: 'alert',
  temperature: 37,
};
const score = (patch: Partial<NewsInput>) => news2({ ...WELL, ...patch }, 40).score;
const each = (key: keyof NewsInput, pairs: [number, number][]) =>
  expect(pairs.map(([v]) => score({ [key]: v }))).toEqual(pairs.map(([, s]) => s));

describe('NEWS2', () => {
  it('scores each measure at the edges of its bands', () => {
    each('respiration', [
      [8, 3],
      [9, 1],
      [11, 1],
      [12, 0],
      [20, 0],
      [21, 2],
      [24, 2],
      [25, 3],
    ]);
    each('oxygen', [
      [91, 3],
      [92, 2],
      [93, 2],
      [94, 1],
      [95, 1],
      [96, 0],
    ]);
    each('bpSystolic', [
      [90, 3],
      [91, 2],
      [100, 2],
      [101, 1],
      [110, 1],
      [111, 0],
      [219, 0],
      [220, 3],
    ]);
    each('pulse', [
      [40, 3],
      [41, 1],
      [50, 1],
      [51, 0],
      [90, 0],
      [91, 1],
      [110, 1],
      [111, 2],
      [130, 2],
      [131, 3],
    ]);
    each('temperature', [
      [35, 3],
      [35.1, 1],
      [36, 1],
      [36.1, 0],
      [38, 0],
      [38.1, 1],
      [39, 1],
      [39.1, 2],
    ]);
    expect(score({ onOxygen: true })).toBe(2);
    expect(
      ['voice', 'pain', 'unresponsive'].map((c) => score({ consciousness: c as 'voice' })),
    ).toEqual([3, 3, 3]);
  });

  it('names the risk', () => {
    const risk = (patch: Partial<NewsInput>) => news2({ ...WELL, ...patch }, 40).risk;
    expect(risk({})).toBe('low');
    expect(risk({ pulse: 115, respiration: 22 })).toBe('low');
    expect(risk({ consciousness: 'voice' })).toBe('low_medium');
    expect(risk({ consciousness: 'voice', pulse: 115 })).toBe('medium');
    expect(risk({ consciousness: 'voice', respiration: 25, pulse: 100 })).toBe('high');
  });

  it('says why there is no score', () => {
    expect(news2({ ...WELL, pulse: null }, 40).reason).toBe('incomplete');
    expect(news2(WELL, null).reason).toBe('age_unknown');
    expect(news2(WELL, 15).reason).toBe('child');
    expect(news2(WELL, 16).score).toBe(0);
  });
});

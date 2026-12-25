import { describe, expect, it } from 'vitest';

import { accentFromPixels, contrastWithWhite, NEUTRAL_ACCENT } from '../components/print/accent';

type Px = [number, number, number, number?];
const pixels = (...groups: [Px, number][]) =>
  groups.flatMap(([[r, g, b, a = 255], n]) => Array.from({ length: n }, () => [r, g, b, a]).flat());
const rgb = (hex: string) =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];

describe('accent from the logo', () => {
  it('measures contrast with white as WCAG does', () => {
    expect(contrastWithWhite([255, 255, 255])).toBeCloseTo(1, 2);
    expect(contrastWithWhite([0, 0, 0])).toBeCloseTo(21, 2);
  });

  it('keeps a colour that white already reads on', () => {
    expect(accentFromPixels(pixels([[15, 118, 110], 10]))).toBe('#0f766e');
  });

  it('darkens a light colour until the contrast is enough, keeping its hue', () => {
    const [r, g, b] = rgb(accentFromPixels(pixels([[255, 220, 0], 10])));
    expect(contrastWithWhite([r, g, b])).toBeGreaterThanOrEqual(4.5);
    expect(r).toBeGreaterThan(g);
    expect(g).toBeGreaterThan(b);
  });

  it('takes the most common saturated colour, ignoring white, grey and see-through', () => {
    const data = pixels(
      [[255, 255, 255], 500],
      [[120, 120, 120], 100],
      [[0, 200, 0, 0], 900],
      [[160, 20, 20], 60],
      [[20, 40, 160], 30],
    );
    expect(accentFromPixels(data)).toBe('#a01414');
  });

  it('falls back to the neutral ink for grey, black, empty and nearly grey pictures', () => {
    for (const data of [
      [],
      pixels([[128, 130, 132], 10]),
      pixels([[0, 0, 0], 10]),
      pixels([[255, 0, 0, 0], 10]),
      pixels([[90, 90, 90], 99], [[255, 0, 0], 1]),
    ]) {
      expect(accentFromPixels(data)).toBe(NEUTRAL_ACCENT);
    }
  });
});

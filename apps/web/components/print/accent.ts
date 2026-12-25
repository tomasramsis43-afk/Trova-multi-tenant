/** The colour of the printed documents, taken from the company's own logo. */

export const NEUTRAL_ACCENT = '#1d1a45';

/** Hues are counted in this many slices of the colour wheel. */
const SLICES = 24;

type Rgb = [number, number, number];

/** WCAG contrast of white text on a colour. */
export function contrastWithWhite([r, g, b]: Rgb): number {
  const linear = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 1.05 / (0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b) + 0.05);
}

function hue([r, g, b]: Rgb): number {
  const max = Math.max(r, g, b);
  const chroma = max - Math.min(r, g, b);
  const sixth =
    max === r ? (g - b) / chroma : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
  return (sixth * 60 + 360) % 360;
}

/**
 * The most common saturated colour of RGBA pixels, darkened until white text reads on it.
 * A grey, black, white or empty picture gives the neutral ink.
 */
export function accentFromPixels(data: ArrayLike<number>): string {
  const slices = Array.from({ length: SLICES }, () => ({ n: 0, r: 0, g: 0, b: 0 }));
  let opaque = 0;
  let coloured = 0;
  for (let i = 0; i + 3 < data.length; i += 4) {
    if (data[i + 3]! < 128) continue;
    opaque++;
    const rgb: Rgb = [data[i]!, data[i + 1]!, data[i + 2]!];
    const max = Math.max(...rgb);
    const chroma = max - Math.min(...rgb);
    if (chroma < 40 || chroma / max < 0.3) continue;
    coloured++;
    const slice = slices[Math.floor((hue(rgb) / 360) * SLICES) % SLICES]!;
    slice.n++;
    slice.r += rgb[0];
    slice.g += rgb[1];
    slice.b += rgb[2];
  }
  // A few stray coloured pixels in a grey logo are not its colour.
  if (!coloured || coloured < opaque * 0.05) return NEUTRAL_ACCENT;

  // A colour that falls on the edge of two slices is counted with its neighbours.
  const around = (i: number) => [-1, 0, 1].map((d) => slices[(i + d + SLICES) % SLICES]!);
  const weight = (i: number) => around(i).reduce((sum, s) => sum + s.n, 0) + slices[i]!.n;
  let best = 0;
  for (let i = 1; i < SLICES; i++) if (weight(i) > weight(best)) best = i;
  const near = around(best);
  const n = near.reduce((sum, s) => sum + s.n, 0);
  let rgb = (['r', 'g', 'b'] as const).map((k) =>
    Math.round(near.reduce((sum, s) => sum + s[k], 0) / n),
  ) as Rgb;
  while (contrastWithWhite(rgb) < 4.5) rgb = rgb.map((v) => Math.floor(v * 0.95)) as Rgb;
  return `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/** Reads a logo through a canvas. Any failure gives the neutral ink; it never rejects. */
export function accentFromLogo(src: string): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onerror = () => resolve(NEUTRAL_ACCENT);
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        const scale = Math.min(1, 64 / Math.max(img.width, img.height));
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(accentFromPixels(ctx.getImageData(0, 0, canvas.width, canvas.height).data));
      } catch {
        resolve(NEUTRAL_ACCENT);
      }
    };
    img.src = src;
  });
}

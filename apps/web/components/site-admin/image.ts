import { api, ApiError } from '../../lib/api';

export const MAX_SIDE = 1200;
export const MAX_BYTES = 280 * 1024;
const QUALITIES = [0.85, 0.75, 0.65, 0.55, 0.45];

type Encode = (width: number, height: number, quality: number) => Promise<Blob>;

/** Lowers the quality, then the size, until the picture fits under the limit. */
export async function fitImage(width: number, height: number, encode: Encode): Promise<Blob> {
  let scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  for (let attempt = 0; attempt < 6; attempt++, scale *= 0.75) {
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    for (const q of QUALITIES) {
      const blob = await encode(w, h, q);
      if (blob.size <= MAX_BYTES) return blob;
    }
  }
  throw new ApiError(0, 'IMAGE_TOO_LARGE');
}

const toBlob = (canvas: HTMLCanvasElement, type: string, quality: number) =>
  new Promise<Blob | null>((done) => canvas.toBlob(done, type, quality));

export async function resizeImage(file: File): Promise<Blob> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new ApiError(0, 'IMAGE_UNREADABLE');
  }
  const canvas = document.createElement('canvas');
  try {
    return await fitImage(bitmap.width, bitmap.height, async (w, h, quality) => {
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new ApiError(0, 'IMAGE_UNREADABLE');
      ctx.drawImage(bitmap, 0, 0, w, h);
      const webp = await toBlob(canvas, 'image/webp', quality);
      // A browser that cannot write WebP hands back PNG instead.
      if (webp?.type === 'image/webp') return webp;
      // JPEG has no transparency: put white behind, not black.
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'source-over';
      const jpeg = await toBlob(canvas, 'image/jpeg', quality);
      if (!jpeg) throw new ApiError(0, 'IMAGE_UNREADABLE');
      return jpeg;
    });
  } finally {
    bitmap.close();
  }
}

const base64 = (blob: Blob) =>
  new Promise<string>((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => fail(new ApiError(0, 'IMAGE_UNREADABLE'));
    reader.readAsDataURL(blob);
  });

/** `endpoint` is /v1/site/images or /v1/shop/images. */
export async function uploadImage(endpoint: string, file: File): Promise<string> {
  const data = await base64(await resizeImage(file));
  const { id } = await api<{ id: string }>(endpoint, { method: 'POST', body: { data } });
  return id;
}

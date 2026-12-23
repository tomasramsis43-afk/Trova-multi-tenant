import { ApiError } from '../../lib/api';

/** The server refuses a longer data URL. */
export const MAX_LOGO = 90_000;
const SIDES = [320, 240, 180, 120];

/** Shrinks a picked picture to a small PNG (keeps transparency) as a data URL. */
export async function logoFromFile(file: File): Promise<string> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new ApiError(0, 'IMAGE_UNREADABLE');
  }
  try {
    const canvas = document.createElement('canvas');
    for (const side of SIDES) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) break;
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const url = canvas.toDataURL('image/png');
      if (url.length <= MAX_LOGO) return url;
    }
    throw new ApiError(0, 'IMAGE_TOO_LARGE');
  } finally {
    bitmap.close();
  }
}

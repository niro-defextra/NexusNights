/**
 * Turn a chosen image file into a square, reasonably small avatar before it
 * ever reaches the server or localStorage. Keeps profile uploads fast and
 * avoids storing 8MB camera shots.
 */
export async function fileToAvatarDataUrl(file: File, size = 512): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('not_an_image');
  if (file.size > 12 * 1024 * 1024) throw new Error('image_too_large');

  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error('image_decode_failed');

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas_unavailable');

  const side = Math.min(bitmap.width, bitmap.height);
  const sx = (bitmap.width - side) / 2;
  const sy = (bitmap.height - side) / 2;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, size, size);
  bitmap.close?.();

  // WebP keeps photographic avatars under ~60KB at 512px.
  const webp = canvas.toDataURL('image/webp', 0.86);
  if (webp.startsWith('data:image/webp')) return webp;
  return canvas.toDataURL('image/jpeg', 0.86);
}

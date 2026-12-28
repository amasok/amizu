import { PHOTO_LIMITS } from '@amizu/contract';

/** 大きさの上限に収まるまで、長い辺 (px) と画質を順に下げる */
const STEPS = [
  [PHOTO_LIMITS.edge, 0.85],
  [PHOTO_LIMITS.edge, 0.7],
  [1_600, 0.6],
  [1_200, 0.5],
] as const;

/**
 * 小さい JPEG に描き直す。描き直すと、撮った場所などの付属情報が消える。
 * 向きの情報は、ブラウザが描くときに当てはめる。開けない形式なら null
 */
export async function shrink(file: Blob): Promise<Blob | null> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    for (const [edge, quality] of STEPS) {
      const jpeg = await draw(image, edge, quality);
      if (jpeg && jpeg.size <= PHOTO_LIMITS.bytes) return jpeg;
    }
    return null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function draw(image: HTMLImageElement, edge: number, quality: number): Promise<Blob | null> {
  const { naturalWidth, naturalHeight } = image;
  const scale = Math.min(1, edge / Math.max(naturalWidth, naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(naturalHeight * scale));
  const context = canvas.getContext('2d');
  if (!context || naturalWidth === 0) return Promise.resolve(null);
  // JPEG は透明を持てないので、黒くならないように白を敷く
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => {
    canvas.toBlob(resolve, 'image/jpeg', quality);
  });
}

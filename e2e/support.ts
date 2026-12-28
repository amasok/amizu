import type { APIResponse, Page } from '@playwright/test';

/** 付属情報に入れておく、残ってはいけない文字 */
export const SECRET = 'EXAMPLE-LOCATION';

interface ImageFile {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

/** ブラウザに描かせた、架空の写真 */
export async function picture(
  page: Page,
  name: string,
  { width = 300, height = 300, color = '#a8683c', type = 'image/jpeg' } = {},
): Promise<ImageFile> {
  const bytes = await page.evaluate(
    async ([width, height, color, type]) => {
      const canvas = new OffscreenCanvas(width, height);
      const context = canvas.getContext('2d');
      if (!context) throw new Error('描けない');
      context.fillStyle = '#dfe8f5';
      context.fillRect(0, 0, width, height);
      context.fillStyle = color;
      context.arc(width / 2, height / 2, Math.min(width, height) / 3, 0, Math.PI * 2);
      context.fill();
      const blob = await canvas.convertToBlob({ type });
      return [...new Uint8Array(await blob.arrayBuffer())];
    },
    [width, height, color, type] as const,
  );
  return { name, mimeType: type, buffer: Buffer.from(bytes) };
}

/** 「右に 90 度回して見る」という向きと、文字の付いた付属情報 (EXIF) を入れる */
export function withExif(file: ImageFile): ImageFile {
  const text = Buffer.from(`${SECRET}\0`);
  const tiff = Buffer.alloc(8 + 2 + 12 * 2 + 4);
  tiff.write('MM\0*', 0, 'latin1');
  tiff.writeUInt32BE(8, 4);
  tiff.writeUInt16BE(2, 8);
  // [番号, 型, 数, 値]。ImageDescription と Orientation
  tiff.writeUInt16BE(0x010e, 10);
  tiff.writeUInt16BE(2, 12);
  tiff.writeUInt32BE(text.length, 14);
  tiff.writeUInt32BE(tiff.length, 18);
  tiff.writeUInt16BE(0x0112, 22);
  tiff.writeUInt16BE(3, 24);
  tiff.writeUInt32BE(1, 26);
  tiff.writeUInt16BE(6, 30);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff, text]);
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  const { buffer } = file;
  return {
    ...file,
    buffer: Buffer.concat([buffer.subarray(0, 2), head, body, buffer.subarray(2)]),
  };
}

/** 画面と同じに、いまの人の ID を付けて API から読む */
export async function readApi(page: Page, path: string): Promise<APIResponse> {
  const session = await page.request.get('/api/session');
  const { userId } = (await session.json()) as { userId: string };
  return page.request.get(path, { headers: { 'Amizu-User': userId } });
}

/** いまの人に見える作品の名前。並行して流れるほかのテストの、全員に見せた作品も入る */
export async function workNames(page: Page): Promise<string[]> {
  const response = await readApi(page, '/api/works');
  const { works } = (await response.json()) as { works: { name: string }[] };
  return works.map(({ name }) => name);
}

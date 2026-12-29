/** これより多くの区切りがある JPEG は断る。ふつうの写真は数十まで。小さな区切りを並べて時間を使わせないため */
const MAX_SEGMENTS = 1_000;

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const APP0 = 0xe0;
const APP2 = 0xe2;
const APP14 = 0xee;
/** 絵を読むのに要る区切り。順に、DHT・DAC・DQT・DNL・DRI */
const TABLES = [0xc4, 0xcc, 0xdb, 0xdc, 0xdd];
/** 絵の大きさと方式 (SOF)。同じ並びにある DHT・JPG・DAC は違うもの */
const isFrame = (marker: number) =>
  marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
/** 絵のデータの中に出てくる `0xFF` の次のバイト。0 は 0xFF そのもの、0xD0〜0xD7 は途中の区切り */
const inScan = (next: number | undefined) =>
  next === 0 || (next !== undefined && next >= 0xd0 && next <= 0xd7);

const startsWith = (bytes: Uint8Array, at: number, text: string) =>
  Array.from(text).every((letter, index) => bytes[at + index] === letter.charCodeAt(0));

/**
 * 絵を同じ見た目で開くのに要るものだけを残した JPEG。形が壊れているか、途中で切れていれば null。
 * 位置情報・説明・縮小した画像 (Exif・XMP・IPTC・コメントなど) と、終わりの印の後ろを取り除く。
 * 色は変えないように、ICC プロファイルと、色の方式 (JFIF・Adobe) の決まった長さの部分は残す。
 * 絵のデータは読み解かないので、描き直しはしない
 */
export function cleanJpeg(input: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> | null {
  const { length } = input;
  if (input[0] !== 0xff || input[1] !== SOI) return null;
  // 残すものだけを前から詰めて書く。読む所を追い越さないので、写しは 1 つで足りる
  const bytes = input.slice();
  let written = 2;
  const keep = (start: number, end: number) => {
    if (start !== written) bytes.copyWithin(written, start, end);
    written += end - start;
  };

  let at = 2;
  let framed = false;
  let scanned = false;
  for (let segments = 0; segments < MAX_SEGMENTS; segments++) {
    if (bytes[at] !== 0xff) return null;
    // 印の前には、0xFF をいくつ置いてもよい
    while (bytes[at + 1] === 0xff) at++;
    const marker = bytes[at + 1] ?? 0;
    if (marker === EOI) {
      if (!scanned) return null;
      keep(at, at + 2);
      return bytes.slice(0, written);
    }
    // ここに来てよいのは、長さの付いた区切りだけ
    if (marker < 0xc0 || (marker >= 0xd0 && marker <= SOI) || at + 4 > length) return null;
    const size = ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0);
    const end = at + 2 + size;
    if (size < 2 || end > length) return null;
    const body = at + 4;

    if (marker === SOS) {
      if (!framed) return null;
      scanned = true;
      const next = endOfScan(bytes, end);
      if (next === -1) return null;
      keep(at, next);
      at = next;
      continue;
    }
    if (isFrame(marker)) {
      framed = true;
      keep(at, end);
    } else if (TABLES.includes(marker)) {
      keep(at, end);
    } else if (marker === APP2 && startsWith(bytes, body, 'ICC_PROFILE\0')) {
      keep(at, end);
    } else if (marker === APP0 && size >= 16 && startsWith(bytes, body, 'JFIF\0')) {
      keepHead(at, 16);
      // 縮小した画像の幅と高さ
      bytes.fill(0, written - 2, written);
    } else if (marker === APP14 && size >= 14 && startsWith(bytes, body, 'Adobe')) {
      keepHead(at, 14);
    }
    at = end;
  }
  return null;

  /** 決まった長さ (長さの欄を含む) までを残し、その長さに書き直す */
  function keepHead(start: number, size: number) {
    keep(start, start + 2 + size);
    bytes[written - size] = 0;
    bytes[written - size + 1] = size;
  }
}

/** `cleanJpeg` を通した JPEG の、幅と高さ (px)。頭のほうだけを渡してよい。見つからなければ null */
export function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  const at = (index: number) => bytes[index] ?? 0;
  const pair = (index: number) => (at(index) << 8) | at(index + 1);
  let start = 2;
  while (start + 9 <= bytes.length && at(start) === 0xff && at(start + 1) !== SOS) {
    if (isFrame(at(start + 1))) {
      const [height, width] = [pair(start + 5), pair(start + 7)];
      return width > 0 && height > 0 ? { width, height } : null;
    }
    start += 2 + pair(start + 2);
  }
  return null;
}

/** `from` から続く絵のデータの、次の印の場所。なければ -1 */
function endOfScan(bytes: Uint8Array, from: number): number {
  // indexOf は呼ぶたびに時間がかかり、0xFF の多い絵で遅くなるので、1 バイトずつ見る
  const last = bytes.length - 1;
  let at = from;
  while (at < last) {
    if (bytes[at] !== 0xff) {
      at += 1;
      continue;
    }
    const next = bytes[at + 1];
    if (inScan(next)) at += 2;
    else if (next === 0xff) at += 1;
    else return at;
  }
  return -1;
}

/** 決まった符号 (RFC 1951 の 3.2.6) を、下の桁から書ける並びにしたもの。0〜255 は値、256 は終わり、257 からは長さ */
const reverse = (code: number, bits: number) => {
  let reversed = 0;
  for (let i = 0; i < bits; i += 1) reversed |= ((code >> i) & 1) << (bits - 1 - i);
  return reversed;
};
const BITS = Uint8Array.from({ length: 288 }, (_, symbol) =>
  symbol < 144 ? 8 : symbol < 256 ? 9 : symbol < 280 ? 7 : 8,
);
const CODES = Uint16Array.from({ length: 288 }, (_, symbol) => {
  const start = symbol < 144 ? 48 : symbol < 256 ? 400 - 144 : symbol < 280 ? -256 : 192 - 280;
  return reverse(start + symbol, BITS[symbol] ?? 0);
});

/** 番号と、続けて書く余りの桁。長さも距離も、大きいほど 1 つの番号が広い範囲を受け持つ (3.2.5) */
const split = (value: number, perStep: number) => {
  let extra = 0;
  while (value >> extra >= 2 * perStep) extra += 1;
  const code = extra * perStep + (value >> extra);
  return { code, extra, rest: value & ((1 << extra) - 1) };
};

const SHORTEST = 3;
const LONGEST = 258;
/** 長さごとの、番号と余りをつなげた並びと、その桁数 */
const LENGTHS = Array.from({ length: LONGEST + 1 }, (_, length) => {
  if (length < SHORTEST) return { code: 0, bits: 0 };
  const { code, extra, rest } =
    length === LONGEST ? { code: 28, extra: 0, rest: 0 } : split(length - SHORTEST, 4);
  const bits = BITS[257 + code] ?? 0;
  return { code: (CODES[257 + code] ?? 0) | (rest << bits), bits: bits + extra };
});
const LENGTH_CODES = Uint32Array.from(LENGTHS, ({ code }) => code);
const LENGTH_BITS = Uint8Array.from(LENGTHS, ({ bits }) => bits);

/** 32 ビットを超えない間は、余りを取るのを待てる (RFC 1950 の Adler-32) */
const ADLER = { base: 65_521, most: 5_552 } as const;

/**
 * 平らに塗った絵を縮める (zlib の形)。`stride` は 1 行の長さ。
 * 「左と同じ」と「真上と同じ」の続きだけを探す。何でも縮める CompressionStream より少し大きくなるが、
 * かかる CPU 時間は何分の 1 かで済む
 */
export const deflateRows = (rows: Uint8Array, stride: number): Uint8Array<ArrayBuffer> => {
  const { length } = rows;
  // どの値も 9 ビットまでなので、これを超えない
  const out = new Uint8Array(Math.ceil((length * 9) / 8) + 16);
  out[0] = 0x78;
  out[1] = 0x01;
  let at = 2;
  // 最後のかたまり (1) で、決まった符号 (01)
  let buffer = 0b011;
  let held = 3;
  const { code, extra, rest } = split(stride - 1, 2);
  const above = reverse(code, 5) | (rest << 5);
  const aboveBits = 5 + extra;

  let i = 0;
  while (i < length) {
    const value = rows[i] as number;
    const most = Math.min(LONGEST, length - i);
    let left = 0;
    if (i > 0 && rows[i - 1] === value) {
      left = 1;
      while (left < most && rows[i + left] === value) left += 1;
    }
    let up = 0;
    if (left < most && i >= stride) {
      while (up < most && rows[i + up] === rows[i + up - stride]) up += 1;
    }
    const long = left >= up ? left : up;
    if (long >= SHORTEST) {
      buffer |= (LENGTH_CODES[long] as number) << held;
      held += LENGTH_BITS[long] as number;
      while (held >= 8) {
        out[at++] = buffer & 255;
        buffer >>>= 8;
        held -= 8;
      }
      // 距離 1 の番号は 0 で、5 桁とも 0
      if (left < up) buffer |= above << held;
      held += left < up ? aboveBits : 5;
      i += long;
    } else {
      buffer |= (CODES[value] as number) << held;
      held += BITS[value] as number;
      i += 1;
    }
    while (held >= 8) {
      out[at++] = buffer & 255;
      buffer >>>= 8;
      held -= 8;
    }
  }
  // 終わりの印は、7 桁とも 0
  held += BITS[256] as number;
  for (; held > 0; held -= 8) {
    out[at++] = buffer & 255;
    buffer >>>= 8;
  }

  let a = 1;
  let b = 0;
  for (let from = 0; from < length; from += ADLER.most) {
    const to = Math.min(length, from + ADLER.most);
    for (let k = from; k < to; k += 1) {
      a += rows[k] as number;
      b += a;
    }
    a %= ADLER.base;
    b %= ADLER.base;
  }
  new DataView(out.buffer).setUint32(at, ((b << 16) | a) >>> 0);
  return out.slice(0, at + 4);
};

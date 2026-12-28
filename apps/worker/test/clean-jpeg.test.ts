import { PHOTO_LIMITS } from '@amizu/contract';
import { describe, expect, it } from 'vitest';
import { cleanJpeg } from '../src/photos/clean-jpeg.ts';
import { jpeg, outcome, Server } from './support/server.ts';

const SECRET = 'EXAMPLE-LOCATION';
const text = (value: string) => new TextEncoder().encode(value);
const hex = (value: string) => Uint8Array.fromHex(value.replaceAll(' ', ''));
const join = (...parts: Uint8Array[]) =>
  new Uint8Array(parts.flatMap((part) => [...part])) satisfies Uint8Array<ArrayBuffer>;
/** 長さの付いた区切り */
const segment = (marker: number, ...body: Uint8Array[]) => {
  const content = join(...body);
  const size = content.length + 2;
  return join(new Uint8Array([0xff, marker, size >> 8, size & 0xff]), content);
};

const START = hex('ffd8');
const END = hex('ffd9');
const JFIF = segment(0xe0, text('JFIF\0'), hex('0102 01 0048 0048 00 00'));
const ADOBE = segment(0xee, text('Adobe'), hex('0064 0000 0000 01'));
const ICC = segment(0xe2, text('ICC_PROFILE\0'), hex('01 01'), text('色の表'));
const TABLES = [segment(0xdb, new Uint8Array(65)), segment(0xc4, new Uint8Array(20))];
const FRAME = segment(0xc2, hex('08 0001 0001 01 01 11 00'));
const RESTART = segment(0xdd, hex('0004'));
const SCAN = segment(0xda, hex('01 01 00 00 3f 00'));
// 0xFF そのもの (ff00) と、途中の区切り (ffd0) を含む
const DATA = hex('12 ff00 34 ffd0 ff00 ff00 56');

const HIDDEN: [string, Uint8Array<ArrayBuffer>][] = [
  ['Exif', segment(0xe1, text(`Exif\0\0${SECRET}`))],
  ['XMP', segment(0xe1, text(`http://ns.adobe.com/xap/1.0/\0<x>${SECRET}</x>`))],
  ['IPTC', segment(0xed, text(`Photoshop 3.0\0${SECRET}`))],
  ['コメント', segment(0xfe, text(SECRET))],
  ['ICC でない APP2', segment(0xe2, text(`MPF\0${SECRET}`))],
  ['JFIF の縮小した画像', segment(0xe0, text(`JFXX\0${SECRET}`))],
  ['Adobe でない APP14', segment(0xee, text(SECRET))],
  ['知らない区切り', segment(0xf0, text(SECRET))],
  ['中身のない区切り', segment(0xef)],
];

describe('付属情報を取り除く', () => {
  const clean = join(START, JFIF, ADOBE, ICC, ...TABLES, FRAME, RESTART, SCAN, DATA, END);

  it('絵と色に要るものだけの JPEG は、1 バイトも変えない', () => {
    expect(cleanJpeg(clean)).toEqual(clean);
    // 何度かに分けて描く形式 (プログレッシブ)
    const scans = join(START, FRAME, SCAN, DATA, ...TABLES, SCAN, DATA, SCAN, END);
    expect(cleanJpeg(scans)).toEqual(scans);
  });

  it.each(HIDDEN)('%s を、どこにあっても取り除く', (_name, hidden) => {
    const before = [START, hidden, JFIF, hidden, ADOBE, ICC, hidden, ...TABLES, FRAME];
    const dirty = join(...before, hidden, RESTART, SCAN, DATA, hidden, END);
    expect(cleanJpeg(dirty)).toEqual(clean);
  });

  it('終わりの印の後ろと、印の前の詰め物を取り除く', () => {
    const padded = join(START, hex('ffffff'), JFIF, ADOBE, ICC, ...TABLES, FRAME, RESTART);
    expect(cleanJpeg(join(padded, SCAN, DATA, END, text(SECRET), START))).toEqual(clean);
  });

  it('JFIF と Adobe は、決まった長さだけを残す', () => {
    const jfif = segment(0xe0, text('JFIF\0'), hex('0102 01 0048 0048 02 02'), text(SECRET));
    const adobe = segment(0xee, text('Adobe'), hex('0064 0000 0000 01'), text(SECRET));
    const dirty = join(START, jfif, adobe, ICC, ...TABLES, FRAME, RESTART, SCAN, DATA, END);
    expect(cleanJpeg(dirty)).toEqual(clean);
  });

  it('送られた中身を書き換えない', () => {
    const dirty = join(START, ...HIDDEN.map(([, one]) => one), FRAME, SCAN, DATA, END);
    const copy = dirty.slice();
    cleanJpeg(dirty);
    expect(dirty).toEqual(copy);
  });
});

describe('壊れた JPEG', () => {
  const whole = join(START, JFIF, HIDDEN[0]?.[1] ?? START, FRAME, SCAN, DATA, END);

  it('どこで切れていても断る', () => {
    expect(cleanJpeg(whole)).not.toBeNull();
    for (let length = 0; length < whole.length; length++) {
      expect(cleanJpeg(whole.slice(0, length)), String(length)).toBeNull();
    }
  });

  it.each<[string, Uint8Array<ArrayBuffer>]>([
    ['長さが 0', join(START, hex('ffe1 0000'), FRAME, SCAN, DATA, END)],
    ['長さが 1', join(START, hex('ffe1 0001'), FRAME, SCAN, DATA, END)],
    ['長さが終わりを越える', join(START, FRAME, hex('ffe1 ffff'), SCAN, DATA, END)],
    ['区切りの後ろに印がない', join(START, JFIF, text('x'), FRAME, SCAN, DATA, END)],
    ['始まりが 2 つ', join(START, START, FRAME, SCAN, DATA, END)],
    ['絵のデータがない', join(START, FRAME, END)],
    ['大きさがない', join(START, SCAN, DATA, END)],
    ['0xFF だけが続く', join(START, new Uint8Array(1_000).fill(0xff))],
    ['PNG', hex('89504e470d0a1a0a')],
  ])('%s のは断る', (_name, content) => {
    expect(cleanJpeg(content)).toBeNull();
  });

  it('小さな区切りを並べたものは断る', () => {
    const many = (count: number) =>
      join(START, ...Array.from({ length: count }, () => RESTART), FRAME, SCAN, DATA, END);
    expect(cleanJpeg(many(900))).not.toBeNull();
    expect(cleanJpeg(many(1_000))).toBeNull();
  });

  it('1 バイトずつ書き換えても、例外を投げず、長くならない', () => {
    for (let index = 0; index < whole.length; index++) {
      for (const value of [0x00, 0x01, 0xc0, 0xd8, 0xd9, 0xda, 0xe1, 0xff]) {
        const broken = whole.slice();
        broken[index] = value;
        expect((cleanJpeg(broken) ?? []).length).toBeLessThanOrEqual(whole.length);
      }
    }
  });
});

it('API に直に送られた写真も、付属情報を除いて保存し、除いた後の大きさで数える', async () => {
  const a = new Server().person('a@example.com');
  const work = await a.create();
  const plain = jpeg(200, 7);
  const hidden = HIDDEN.map(([, one]) => one);
  const content = join(plain.slice(0, 2), ...hidden, plain.slice(2), text(SECRET));
  const { id } = await a.addPhoto(work, { content });
  const saved = await a.send('GET', `/${work.id}/photos/${id}`);
  expect(new Uint8Array(await saved.arrayBuffer())).toEqual(plain);
  const settings = await a.send('GET', '');
  expect(settings.status).toBe(200);
  const cut = await a.upload(work, { content: content.slice(0, 150) });
  expect(await outcome(cut)).toEqual([400, 'invalid_photo']);
});

it('上限の大きさの、いちばん手間のかかる絵でも、除き終える', () => {
  // 0xFF が続く絵と、終わりまで印のない絵
  const pairs = jpeg(PHOTO_LIMITS.bytes);
  for (let at = 25; at < pairs.length - 3; at += 2) pairs[at] = 0xff;
  for (const content of [pairs, jpeg(PHOTO_LIMITS.bytes, 0x55), jpeg(PHOTO_LIMITS.bytes, 0xff)]) {
    expect(cleanJpeg(content)).toEqual(content);
  }
});

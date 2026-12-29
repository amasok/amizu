// 写真の印を壊しにいく: 控えの形の違いと、極端な大きさの写真や枠
import type { Work } from '@amizu/contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isInside, stageOf, toFrame, toMark, toPhoto } from '../src/photo-marks.ts';
import { clampZoom, wholeOf, zoomAt } from '../src/zoom.ts';
import { enter, HANA, newDevice, photo, tamper, work } from './support/device.ts';

beforeEach(newDevice);
afterEach(() => {
  vi.unstubAllGlobals();
});

/** くまの作品の控えを、`photos` を差し替えた中身にして読む */
async function readTampered(photos: unknown[]) {
  const bear: Work = work('bear', { photos: [photo('p1')] });
  const { store, hold } = await enter(HANA, { now: () => 1 });
  await store.saveWork(hold, bear, false);
  const { value, savedAt } = (await store.work(hold, 'bear')) ?? {};
  await tamper('work/bear', { work: { ...value, photos }, versions: null, savedAt, viewedAt: 1 });
  return (await store.work(hold, 'bear'))?.value.photos;
}

describe('控え', () => {
  const bare = { id: 'p1', view: 'front', note: '' };

  it('marks のない前の控えは、印なしとして読む', async () => {
    expect(await readTampered([bare])).toEqual([{ ...bare, marks: {} }]);
  });

  it('知らない種類と欄は捨てて、知っている印は読む', async () => {
    const top = { x: 0.5, y: 0.1 };
    const marks = { top, tail: { x: 0.2, y: 0.2 }, hat: 'x' };
    expect(await readTampered([{ ...bare, marks }])).toEqual([{ ...bare, marks: { top } }]);
  });
});

describe('極端な大きさ', () => {
  const sizes = [
    { width: 1, height: 1 },
    { width: 1, height: 2048 },
    { width: 2048, height: 1 },
    { width: 65_535, height: 1 },
  ];
  const frames = [
    { width: 1, height: 1 },
    { width: 320, height: 192 },
    { width: 4000, height: 100 },
  ];

  it('指の間隔が急に変わって大きく拡大や縮小をしても、位置は数のままで、写真の中に収まる', () => {
    for (const size of sizes) {
      for (const frame of frames) {
        const stage = stageOf(size, frame);
        const { box, unit } = stage;
        let zoom = wholeOf(box);
        for (const factor of [1e6, 1e-6, 1.5, 100, 0.01]) {
          zoom = zoomAt(zoom, factor, { x: box.width, y: 0 }, box, unit);
          zoom = clampZoom({ ...zoom, x: zoom.x + 1e9, y: zoom.y - 1e9 }, box, unit);
          expect(Object.values(zoom).every((value) => Number.isFinite(value))).toBe(true);
          const center = toPhoto({ x: frame.width / 2, y: frame.height / 2 }, stage, zoom);
          expect(isInside(toMark(center))).toBe(true);
          const back = toPhoto(toFrame({ x: 0.25, y: 0.75 }, stage, zoom), stage, zoom);
          expect(back.x).toBeCloseTo(0.25, 6);
          expect(back.y).toBeCloseTo(0.75, 6);
        }
      }
    }
  });
});

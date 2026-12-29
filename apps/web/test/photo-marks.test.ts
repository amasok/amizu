import type { Photo, PhotoMarks, PhotoView } from '@amizu/contract';
import { describe, expect, it } from 'vitest';
import { isWriting } from '../src/offline-band.tsx';
import {
  canMark,
  isInside,
  marksToSend,
  nextKind,
  photoToMark,
  stageOf,
  toFrame,
  toMark,
  toPhoto,
} from '../src/photo-marks.ts';
import { clampZoom, wholeOf, zoomAt } from '../src/zoom.ts';

const FRAME = { width: 360, height: 400 };
const photo = (view: PhotoView, marks: PhotoMarks = {}, id: string = view): Photo => ({
  id,
  view,
  note: '',
  marks,
});
const TOP = { x: 0.5, y: 0.1 };

describe('写真の位置と、画面の場所の行き来', () => {
  it.each([
    // [もとの大きさ, 写真の左上と右下が出る場所]
    ['縦長', { width: 1000, height: 2000 }, { x: 80, y: 0 }, { x: 280, y: 400 }],
    ['横長', { width: 2000, height: 1000 }, { x: 0, y: 110 }, { x: 360, y: 290 }],
    ['枠と同じ比', { width: 36, height: 40 }, { x: 0, y: 0 }, { x: 360, y: 400 }],
  ])('%s の写真は、比を保って真ん中に出る。まわりの余白は、写真の外', (_, size, start, end) => {
    const stage = stageOf(size, FRAME);
    const whole = wholeOf(stage.box);
    const near = (at: { x: number; y: number }) => ({
      x: expect.closeTo(at.x, 6) as number,
      y: expect.closeTo(at.y, 6) as number,
    });
    expect(toFrame({ x: 0, y: 0 }, stage, whole)).toEqual(near(start));
    expect(toFrame({ x: 1, y: 1 }, stage, whole)).toEqual(near(end));
    expect(toPhoto({ x: 180, y: 200 }, stage, whole)).toEqual(near({ x: 0.5, y: 0.5 }));
    for (const [x, y, inside] of [
      [start.x + 1, start.y + 1, true],
      [end.x - 1, end.y - 1, true],
      [start.x - 1, 200, false],
      [end.x + 1, 200, false],
      [180, start.y - 1, false],
      [180, end.y + 1, false],
    ] as const) {
      expect(isInside(toPhoto({ x, y }, stage, whole))).toBe(inside);
    }
  });

  it('拡大して動かしても、同じ所に戻る。押した所は、拡大しても動かない', () => {
    for (const size of [
      { width: 1000, height: 2000 },
      { width: 2000, height: 1000 },
    ]) {
      const stage = stageOf(size, FRAME);
      const { box, unit } = stage;
      const at = { x: 0.3 * box.width, y: 0.7 * box.height };
      const zoom = zoomAt(wholeOf(box), 3, at, box, unit);
      expect(zoom.scale).toBe(3);
      const before = toFrame({ x: 0.3, y: 0.7 }, stage, wholeOf(box));
      const after = toFrame({ x: 0.3, y: 0.7 }, stage, zoom);
      expect(after.x).toBeCloseTo(before.x, 6);
      expect(after.y).toBeCloseTo(before.y, 6);
      const moved = clampZoom({ ...zoom, x: zoom.x + 0.05 }, box, unit);
      const point = { x: 0.42, y: 0.61 };
      expect(toMark(toPhoto(toFrame(point, stage, moved), stage, moved))).toEqual(point);
      // 1 px 動かしたときの差は、拡大した分だけ小さい
      const step = toPhoto({ x: after.x + 1, y: after.y }, stage, zoom).x - 0.3;
      expect(step).toBeCloseTo(1 / (unit * 3 * box.width), 9);
    }
  });

  it('写真の外まで動かした印は、端で止める', () => {
    expect(toMark({ x: -0.2, y: 1.7 })).toEqual({ x: 0, y: 1 });
    expect(toMark({ x: 0.123456, y: 0.99999 })).toEqual({ x: 0.1235, y: 1 });
  });
});

describe('印の順番と、送るもの', () => {
  it('次の種類は、順に、付けていないものへ。終わりまで行ったら初めから。全部あれば、ない', () => {
    expect(nextKind({})).toBe('top');
    expect(nextKind({ top: TOP }, 'top')).toBe('bottom');
    expect(nextKind({ neck: TOP, rightEye: TOP }, 'neck')).toBe('top');
    const all = { top: TOP, bottom: TOP, left: TOP, right: TOP, leftEye: TOP, rightEye: TOP };
    expect(nextKind(all, 'top')).toBe('neck');
    expect(nextKind({ ...all, neck: TOP }, 'top')).toBeUndefined();
  });

  it('直した種類だけを送る。消した印は null', () => {
    const before = { top: TOP, left: TOP, neck: TOP };
    const after = { ...before, left: { x: 0.2, y: 0.1 }, right: TOP, neck: undefined };
    expect(marksToSend(before, after)).toEqual({
      left: { x: 0.2, y: 0.1 },
      right: TOP,
      neck: null,
    });
    expect(marksToSend(before, { ...before, top: { ...TOP } })).toEqual({});
  });
});

describe('入口', () => {
  it('正面の写真のどれにも印がないときだけ、初めの正面の写真に勧める', () => {
    const [front, second] = [photo('front'), photo('front', {}, 'second')];
    const side = photo('side', { top: TOP });
    expect(photoToMark({ photos: [side, front, second] })).toBe(front);
    expect(photoToMark({ photos: [front, photo('front', { top: TOP })] })).toBeUndefined();
    // 印を全部消した写真には、絵の大きさだけが残る
    const erased = photo('front', { size: { width: 3, height: 4 } });
    expect(photoToMark({ photos: [erased] })).toBe(erased);
    expect(photoToMark({ photos: [side] })).toBeUndefined();
    expect(photoToMark({ photos: [] })).toBeUndefined();
  });

  it('高さの写らない向きには出さない。付けた後に向きを変えた写真には出す', () => {
    expect(canMark(photo('back'))).toBe(true);
    expect(canMark(photo('top'))).toBe(false);
    expect(canMark(photo('other', { top: TOP }))).toBe(true);
  });

  it('印を付けている間は、新しい版への入れ替えを勧めない', () => {
    expect(isWriting('/works/a1/photos/b2/marks')).toBe(true);
    expect(isWriting('/works/a1/photos/b2')).toBe(false);
    expect(isWriting('/works/a1/edit/details')).toBe(true);
  });
});

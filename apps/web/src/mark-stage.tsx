import { MARK_KINDS, type MarkKind, type MarkPoint, type PhotoMarks } from '@amizu/contract';
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { Point } from './chart-frame.ts';
import { Icon } from './icons.tsx';
import {
  isInside,
  markedKinds,
  type Stage,
  stageOf,
  toFrame,
  toMark,
  toPhoto,
} from './photo-marks.ts';
import { clampZoom, wholeOf, type Zoom, zoomAt } from './zoom.ts';

/** 付いている印を押したとみなす近さ (px) */
const GRAB = 18;
/** 指が動いても、押しただけとみなす長さ (px) */
const TAP = 4;
/** 指で隠れた所を見せる虫めがねの大きさ (px) と倍率 */
const LOUPE = 120;
const LOUPE_SCALE = 2;
/** 矢印で動かす長さ (px)。Shift を押している間は、細かく動かす */
const STEP = 8;
const FINE_STEP = 1;
const KEYS: Partial<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};
/** 番号札を置く側。印を付ける所を隠さないように、本体の外へ出す */
const TAGS: Record<MarkKind, Point> = {
  top: { x: 0, y: -1 },
  bottom: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  leftEye: { x: -0.7, y: -0.7 },
  rightEye: { x: 0.7, y: -0.7 },
  neck: { x: 1, y: 0 },
};
const TAG_AWAY = 22;
const TAG_EDGE = 12;

/** 触れて付けている途中の印 */
interface Draft {
  kind: MarkKind;
  point: MarkPoint;
  /** 触れている所。虫めがねを、その反対側に出す */
  finger: Point;
}
interface Hold {
  pointer: number;
  kind: MarkKind;
  point: MarkPoint;
  start: Point;
  /** 触れた所から、つかんだ印までのずれ */
  offset: Point;
  moved: boolean;
}

/** 写真の上に印を付ける所。1 本の指で付けて動かし、2 本の指で大きさと場所を変える */
export function MarkStage(props: {
  marks: PhotoMarks;
  /** 次に押したときに付く種類 */
  kind: MarkKind;
  label: string;
  describedBy: string;
  /** 写真のもとの大きさ。読み終わるまで null */
  size: { width: number; height: number } | null;
  /** 写真。大きさが分かるまでは、枠いっぱいに収めて出す */
  photo: ReactNode;
  /** 虫めがねの中に出す、同じ写真 */
  closeUp: ReactNode;
  onSelect: (kind: MarkKind) => void;
  /** @param isDone この印は決まり。初めて付けたのなら、次の種類に進む */
  onPlace: (kind: MarkKind, point: MarkPoint, isDone: boolean) => void;
  onNext: () => void;
  onErase: () => void;
}) {
  const { marks, kind, size } = props;
  const element = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState<{ width: number; height: number } | null>(null);
  const [view, setView] = useState<Zoom | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const pointers = useRef(new Map<number, Point>());
  /** 'pinch' の間は、指を全部離すまで印を付けない */
  const gesture = useRef<Hold | 'pinch' | null>(null);

  const stage = size && frame ? stageOf(size, frame) : null;
  const zoom = stage && (view ?? wholeOf(stage.box));

  const change = (update: (zoom: Zoom, stage: Stage) => Zoom) => {
    if (!stage) return;
    setView((before) =>
      clampZoom(update(before ?? wholeOf(stage.box), stage), stage.box, stage.unit),
    );
  };
  /** @param at 画面の同じ所に置いておく点 (枠の中の px)。省くと、選んでいる印か、真ん中 */
  const zoomBy = (factor: number, at?: Point) => {
    change((zoom, stage) => {
      const point = at ? toPhoto(at, stage, zoom) : (marks[kind] ?? null);
      const { box, unit } = stage;
      const fixed = point ? { x: point.x * box.width, y: point.y * box.height } : zoom;
      return zoomAt(zoom, factor, fixed, box, unit);
    });
  };
  const pan = (dx: number, dy: number) => {
    change((zoom, { unit }) => ({
      ...zoom,
      x: zoom.x - dx / (unit * zoom.scale),
      y: zoom.y - dy / (unit * zoom.scale),
    }));
  };
  const placeOf = (event: { clientX: number; clientY: number }): Point => {
    const rect = element.current?.getBoundingClientRect();
    return { x: event.clientX - (rect?.left ?? 0), y: event.clientY - (rect?.top ?? 0) };
  };

  const onWheel = useRef<(event: WheelEvent) => void>(() => undefined);
  useLayoutEffect(() => {
    onWheel.current = (event) => {
      const isZooming = event.ctrlKey || event.metaKey;
      if (!isZooming && (zoom?.scale ?? 1) <= 1) return;
      event.preventDefault();
      if (isZooming) {
        const step = Math.min(Math.max(event.deltaY, -50), 50);
        zoomBy(Math.exp(-step / 100), placeOf(event));
      } else pan(-event.deltaX, -event.deltaY);
    };
  });
  useLayoutEffect(() => {
    const target = element.current;
    if (!target) return;
    const observer = new ResizeObserver(() => {
      const { clientWidth: width, clientHeight: height } = target;
      if (width > 0 && height > 0) setFrame({ width, height });
    });
    observer.observe(target);
    const listener = (event: WheelEvent) => {
      onWheel.current(event);
    };
    target.addEventListener('wheel', listener, { passive: false });
    return () => {
      observer.disconnect();
      target.removeEventListener('wheel', listener);
    };
  }, []);

  /** 押した所にいちばん近い、付いている印 */
  const grabbed = (at: Point, stage: Stage, zoom: Zoom) => {
    const near = markedKinds(marks).flatMap((one) => {
      const point = marks[one];
      if (!point) return [];
      const place = toFrame(point, stage, zoom);
      const offset = { x: place.x - at.x, y: place.y - at.y };
      const distance = Math.hypot(offset.x, offset.y);
      return distance <= GRAB ? [{ kind: one, point, offset, distance }] : [];
    });
    return near.toSorted((a, b) => a.distance - b.distance)[0];
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const start = placeOf(event);
    pointers.current.set(event.pointerId, start);
    // 枠の外で離しても、離したことが分かるようにする
    event.currentTarget.setPointerCapture(event.pointerId);
    if (pointers.current.size > 1) {
      gesture.current = 'pinch';
      setDraft(null);
      return;
    }
    if (!stage || !zoom) return;
    const near = grabbed(start, stage, zoom);
    const pressed = toPhoto(start, stage, zoom);
    // 写真のまわりの余白では、付けない
    if (!near && !isInside(pressed)) return;
    const hold: Hold = near
      ? { ...near, pointer: event.pointerId, start, moved: false }
      : {
          pointer: event.pointerId,
          kind,
          point: toMark(pressed),
          start,
          offset: { x: 0, y: 0 },
          moved: true,
        };
    gesture.current = hold;
    setDraft({ kind: hold.kind, point: hold.point, finger: start });
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const before = pointers.current.get(event.pointerId);
    if (!before || !stage || !zoom) return;
    const now = placeOf(event);
    pointers.current.set(event.pointerId, now);
    const hold = gesture.current;
    if (hold === 'pinch') {
      const other = [...pointers.current].find(([id]) => id !== event.pointerId)?.[1];
      if (!other) return;
      const far = (one: Point) => Math.max(20, Math.hypot(one.x - other.x, one.y - other.y));
      zoomBy(far(now) / far(before), { x: (now.x + other.x) / 2, y: (now.y + other.y) / 2 });
      // 真ん中が動いた分だけ送る
      pan((now.x - before.x) / 2, (now.y - before.y) / 2);
      return;
    }
    if (hold?.pointer !== event.pointerId) return;
    if (!hold.moved && Math.hypot(now.x - hold.start.x, now.y - hold.start.y) < TAP) return;
    hold.moved = true;
    hold.point = toMark(
      toPhoto({ x: now.x + hold.offset.x, y: now.y + hold.offset.y }, stage, zoom),
    );
    setDraft({ kind: hold.kind, point: hold.point, finger: now });
  };
  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.delete(event.pointerId)) return;
    const hold = gesture.current;
    if (pointers.current.size === 0) gesture.current = null;
    if (hold === null || hold === 'pinch' || hold.pointer !== event.pointerId) return;
    gesture.current = null;
    setDraft(null);
    if (event.type !== 'pointerup') return;
    const pressed = stage && zoom && toPhoto(hold.start, stage, zoom);
    if (hold.moved) props.onPlace(hold.kind, hold.point, true);
    // 印の近くを押しただけ。選んでいる印の押し直しか、まだ付けていない印なら、押した所に付ける
    else if ((hold.kind === kind || !marks[kind]) && pressed && isInside(pressed)) {
      props.onPlace(kind, toMark(pressed), true);
    } else props.onSelect(hold.kind);
  };

  /** 拡大していて印が枠から出るなら、印を真ん中に出す */
  const show = (point: MarkPoint) => {
    change((zoom, stage) => {
      const at = toFrame(point, stage, zoom);
      const isSeen =
        at.x >= 0 && at.x <= stage.frame.width && at.y >= 0 && at.y <= stage.frame.height;
      const { box } = stage;
      return isSeen ? zoom : { ...zoom, x: point.x * box.width, y: point.y * box.height };
    });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey || !stage || !zoom) return;
    const { box } = stage;
    const way = KEYS[event.key];
    const point = marks[kind];
    if (way || (event.key === 'Enter' && !point)) {
      let next = toMark({ x: zoom.x / box.width, y: zoom.y / box.height });
      if (way && point) {
        const step = event.shiftKey ? FINE_STEP : STEP;
        const at = toFrame(point, stage, zoom);
        next = toMark(toPhoto({ x: at.x + way[0] * step, y: at.y + way[1] * step }, stage, zoom));
      }
      props.onPlace(kind, next, false);
      show(next);
    } else if (event.key === 'Enter') props.onNext();
    else if (event.key === 'Delete' || event.key === 'Backspace') props.onErase();
    else if (event.key === '+' || event.key === '=') zoomBy(1.5);
    else if (event.key === '-') zoomBy(1 / 1.5);
    else if (event.key === '0') setView(null);
    else return;
    event.preventDefault();
  };

  const shown: PhotoMarks = draft ? { ...marks, [draft.kind]: draft.point } : marks;
  const current = draft?.kind ?? kind;
  /** 写真の置き場所。`scale` は、写真の長い辺の長さ (px)、`center` は、そこに出す写真の点 */
  const placed = (stage: Stage, scale: number, center: Point, width: number, height: number) => ({
    width: stage.box.width * scale,
    height: stage.box.height * scale,
    left: width / 2 - center.x * scale,
    top: height / 2 - center.y * scale,
  });
  return (
    <div className="mark-stage">
      <div
        ref={element}
        className="mark-frame"
        role="application"
        tabIndex={0}
        aria-label={props.label}
        aria-describedby={props.describedBy}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onKeyDown={onKeyDown}
      >
        <div
          className="mark-photo"
          style={
            stage && zoom
              ? placed(stage, stage.unit * zoom.scale, zoom, stage.frame.width, stage.frame.height)
              : { left: 0, top: 0, width: '100%', height: '100%' }
          }
        >
          {props.photo}
        </div>
        {stage && zoom && (
          <svg className="mark-layer" aria-hidden="true">
            {markedKinds(shown).map((one) => {
              const point = shown[one];
              return (
                point && (
                  <Mark
                    key={one}
                    kind={one}
                    at={toFrame(point, stage, zoom)}
                    frame={stage.frame}
                    isCurrent={one === current}
                  />
                )
              );
            })}
          </svg>
        )}
        <div
          className="mark-loupe"
          aria-hidden="true"
          hidden={!draft}
          style={
            draft && stage && draft.finger.x < stage.frame.width / 2 ? { right: 8 } : { left: 8 }
          }
        >
          <div
            className="mark-photo"
            style={
              draft && stage && zoom
                ? placed(
                    stage,
                    stage.unit * zoom.scale * LOUPE_SCALE,
                    { x: draft.point.x * stage.box.width, y: draft.point.y * stage.box.height },
                    LOUPE,
                    LOUPE,
                  )
                : {}
            }
          >
            {props.closeUp}
          </div>
          <svg className="mark-layer">
            <Cross x={LOUPE / 2} y={LOUPE / 2} size={14} />
          </svg>
        </div>
      </div>
      <div className="zoom-buttons">
        <button
          type="button"
          aria-label="写真を小さく"
          disabled={!zoom || zoom.scale <= 1}
          onClick={() => {
            zoomBy(1 / 1.5);
          }}
        >
          <Icon name="minus" />
        </button>
        <button
          type="button"
          aria-label="写真を大きく"
          disabled={!zoom}
          onClick={() => {
            zoomBy(1.5);
          }}
        >
          <Icon name="plus" />
        </button>
      </div>
    </div>
  );
}

/** 真ん中を空けた十字。どんな色の上でも見えるように、暗い縁の中に白い線を引く */
function Cross({ x, y, size }: Point & { size: number }) {
  const [near, far] = [3, size];
  const arms = [
    [-1, 0],
    [1, 0],
    [0, -1],
    [0, 1],
  ] as const;
  const path = arms
    .map(
      ([dx, dy]) =>
        `M${String(x + dx * near)} ${String(y + dy * near)}L${String(x + dx * far)} ${String(y + dy * far)}`,
    )
    .join('');
  return (
    <g className="mark-cross">
      <path d={path} />
      <path d={path} />
    </g>
  );
}

/** 番号札の付いた印。選んでいるものは、札も十字も大きくする */
function Mark(props: {
  kind: MarkKind;
  at: Point;
  frame: { width: number; height: number };
  isCurrent: boolean;
}) {
  const { kind, at, frame, isCurrent } = props;
  /** 枠から出るなら、反対側に置く */
  const away = (from: number, way: number, length: number) => {
    const to = from + way * TAG_AWAY;
    return to < TAG_EDGE || to > length - TAG_EDGE ? from - way * TAG_AWAY : to;
  };
  const tag = {
    x: away(at.x, TAGS[kind].x, frame.width),
    y: away(at.y, TAGS[kind].y, frame.height),
  };
  return (
    <g className={isCurrent ? 'photo-mark current' : 'photo-mark'}>
      <Cross x={at.x} y={at.y} size={isCurrent ? 13 : 9} />
      <circle cx={tag.x} cy={tag.y} r={isCurrent ? 11 : 9} />
      <text x={tag.x} y={tag.y}>
        {MARK_KINDS.indexOf(kind) + 1}
      </text>
    </g>
  );
}

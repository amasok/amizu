import type { Assembly, Pattern } from '@amizu/pattern';
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Icon } from '../icons.tsx';
import { Alert } from '../parts.tsx';
import { lineOf, type Mark, placeLabels, type Spot } from './labels.ts';
import { buildModel, type Hit, type Mode } from './model.ts';
import { EFFORT, createStage, makeRenderer, type Stage } from './stage.ts';
import { type Direction, DIRECTIONS } from './views.ts';

interface Props {
  /** 何の立体か。例「くまのポム」 */
  name: string;
  pattern: Pattern;
  /** 替えるときは、`key` を付けて作り直す */
  assembly: Assembly;
  mode: Mode;
  /** 目立たせる部品 */
  part?: string | null;
  marks?: readonly Mark[];
  /** 初めの向き。変わると、その向きに回る */
  home: Direction;
  onHit?: (hit: Hit | null) => void;
  /** 立体の左下に置くボタン。省くと、向きを選ぶボタン */
  tools?: ReactNode;
  /** 描けないときに、代わりに見られる所 */
  instead: ReactNode;
}

/** 指・マウス・キーボードで回せる立体。描けないときは、案内を出す */
export function SolidView(props: Props) {
  const [attempt, setAttempt] = useState(0);
  const [isBroken, setBroken] = useState(false);
  if (isBroken) {
    return (
      <div className="solid-broken">
        <Alert title="3D を表示できませんでした">
          この端末かブラウザで、立体を描く機能 (WebGL) が使えないか、途中で止まりました。
        </Alert>
        {props.instead}
        <button
          type="button"
          className="button secondary"
          onClick={() => {
            setAttempt(attempt + 1);
            setBroken(false);
          }}
        >
          もう一度描く
        </button>
      </div>
    );
  }
  return (
    <Canvas
      key={attempt}
      {...props}
      onBroken={() => {
        setBroken(true);
      }}
    />
  );
}

/** 指が動いても、押しただけとみなす長さ (px) */
const TAP = 6;
const STEP = 40;
const KEYS: Partial<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-STEP, 0],
  ArrowRight: [STEP, 0],
  ArrowUp: [0, -STEP],
  ArrowDown: [0, STEP],
};
const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
/** 目が多いときは、細かい画面でも、描く点を増やしすぎない */
const ratioFor = ({ totalStitches }: Assembly) =>
  Math.min(window.devicePixelRatio, totalStitches > 20_000 ? 1.5 : 2);

const NO_MARKS: readonly Mark[] = [];
const SIDES = [
  ['side', '横'],
  ['back', '後ろ'],
  ['top', '上'],
] as const;

function Canvas(props: Props & { onBroken: () => void }) {
  const { name, pattern, assembly, mode, part = null, marks = NO_MARKS, home } = props;
  const frame = useRef<HTMLDivElement>(null);
  const place = useRef<HTMLDivElement>(null);
  const stage = useRef<Stage>(null);
  const [spots, setSpots] = useState<Spot[]>([]);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const moved = useRef(0);
  /** 描く道具から呼ばれるときに、いまの値を読む */
  const now = useRef({ marks, home, onBroken: props.onBroken });
  useLayoutEffect(() => {
    now.current = { marks, home, onBroken: props.onBroken };
  });

  const label = () => {
    const [element, current] = [frame.current, stage.current];
    if (!element || !current) return;
    const effort = { left: EFFORT };
    const located = now.current.marks.map(({ key, text, point, except }) => ({
      key,
      text,
      ...current.locate(point, except, effort),
    }));
    setSpots((before) => {
      const next = placeLabels(located, element.clientWidth, element.clientHeight);
      return before.length === 0 && next.length === 0 ? before : next;
    });
  };
  const labelRef = useRef(label);
  useLayoutEffect(() => {
    labelRef.current = label;
  });

  useEffect(() => {
    const [element, holder] = [frame.current, place.current];
    if (!element || !holder) return;
    // 片付けた後の canvas は使い直せないので、毎回作る
    const canvas = document.createElement('canvas');
    let made: Stage;
    let renderer: ReturnType<typeof makeRenderer> | null = null;
    try {
      renderer = makeRenderer(canvas);
      made = createStage({
        renderer,
        model: buildModel(pattern, assembly),
        look: now.current.home,
        clock: {
          request: (callback) => window.requestAnimationFrame(callback),
          cancel: (id) => {
            window.cancelAnimationFrame(id);
          },
        },
        onDraw: () => {
          labelRef.current();
        },
      });
    } catch {
      renderer?.dispose();
      renderer?.forceContextLoss();
      now.current.onBroken();
      return;
    }
    stage.current = made;
    holder.append(canvas);
    const onLost = (event: Event) => {
      event.preventDefault();
      now.current.onBroken();
    };
    canvas.addEventListener('webglcontextlost', onLost);
    const observer = new ResizeObserver(() => {
      made.resize(element.clientWidth, element.clientHeight, ratioFor(assembly));
    });
    observer.observe(element);
    // ホイールだけならページを送る。つまむ動きと、Ctrl か ⌘ を押したホイールで拡大する
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const step = Math.min(Math.max(event.deltaY, -50), 50);
      made.zoomBy(Math.exp(-step / 100), {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      });
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      observer.disconnect();
      element.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('webglcontextlost', onLost);
      stage.current = null;
      made.dispose();
      canvas.remove();
    };
  }, [pattern, assembly]);

  useEffect(() => {
    stage.current?.show(mode, part);
  }, [pattern, assembly, mode, part]);
  useEffect(() => {
    stage.current?.turnTo(home, !calm.matches);
  }, [home]);
  useEffect(() => {
    stage.current?.refresh();
  }, [marks]);

  const turnTo = (direction: Direction) => {
    stage.current?.turnTo(direction, !calm.matches);
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    moved.current = pointers.current.size === 0 ? 0 : Infinity;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    // 枠の外で離しても、離したことが分かるようにする
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const before = pointers.current.get(event.pointerId);
    if (!before) return;
    const at = { x: event.clientX, y: event.clientY };
    const [dx, dy] = [at.x - before.x, at.y - before.y];
    const other = [...pointers.current].find(([id]) => id !== event.pointerId)?.[1];
    pointers.current.set(event.pointerId, at);
    moved.current += Math.hypot(dx, dy);
    if (!other) {
      if (event.shiftKey) stage.current?.panBy(dx, dy);
      else stage.current?.turnBy(dx, dy);
      return;
    }
    // 2 本の指では、つまんで大きさを変え、そろえて動かして送る
    const rect = event.currentTarget.getBoundingClientRect();
    const far = (one: { x: number; y: number }) =>
      Math.max(20, Math.hypot(one.x - other.x, one.y - other.y));
    stage.current?.zoomBy(far(at) / far(before), {
      x: (at.x + other.x) / 2 - rect.left,
      y: (at.y + other.y) / 2 - rect.top,
    });
    stage.current?.panBy(dx / 2, dy / 2);
  };
  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.delete(event.pointerId) || event.type !== 'pointerup') return;
    if (moved.current > TAP || !stage.current) return;
    const rect = event.currentTarget.getBoundingClientRect();
    props.onHit?.(stage.current.hit(event.clientX - rect.left, event.clientY - rect.top));
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const way = KEYS[event.key];
    if (way) {
      if (event.shiftKey) stage.current?.panBy(-way[0], -way[1]);
      else stage.current?.turnBy(...way);
    } else if (event.key === '+' || event.key === '=') stage.current?.zoomBy(1.4);
    else if (event.key === '-') stage.current?.zoomBy(1 / 1.4);
    else if (event.key === '0') turnTo(home);
    else return;
    event.preventDefault();
  };

  return (
    <div className="solid">
      <div
        ref={frame}
        className="solid-frame"
        role="group"
        tabIndex={0}
        aria-label={`${name}の立体。矢印で回し、+ と - で大きさを変え、0 で元の向きに戻せます`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onKeyDown={onKeyDown}
      >
        <div ref={place} role="img" aria-label={`編み図から描いた${name}`} />
        {spots.map((spot) => {
          const { key, x, y, label } = spot;
          const line = lineOf(spot);
          return (
            <div key={key}>
              {line && <hr style={{ left: line.x, top: y, width: line.width }} />}
              <i style={{ left: x, top: y }} />
              {label && (
                <span style={{ left: label.x, top: label.y, minWidth: label.width }}>
                  {label.text}
                </span>
              )}
            </div>
          );
        })}
      </div>
      <div className="solid-tools">
        {props.tools ?? (
          <div role="group" aria-label="見る向き">
            {SIDES.map(([side, text]) => (
              <button
                key={side}
                type="button"
                onClick={() => {
                  turnTo(DIRECTIONS[side]);
                }}
              >
                {text}
              </button>
            ))}
          </div>
        )}
        <div className="solid-zoom">
          <button
            type="button"
            aria-label="立体を大きく"
            onClick={() => stage.current?.zoomBy(1.4)}
          >
            <Icon name="plus" />
          </button>
          <button
            type="button"
            aria-label="立体を小さく"
            onClick={() => stage.current?.zoomBy(1 / 1.4)}
          >
            <Icon name="minus" />
          </button>
          <button
            type="button"
            aria-label={
              home.yaw === DIRECTIONS.front.yaw && home.pitch === DIRECTIONS.front.pitch
                ? '向きを正面に戻す'
                : '向きを元に戻す'
            }
            onClick={() => {
              turnTo(home);
            }}
          >
            <Icon name="turn" />
          </button>
        </div>
      </div>
    </div>
  );
}

import { describePart, expandPart, type Mark, type Part, type Pattern } from '@amizu/pattern';
import {
  type KeyboardEvent,
  type PointerEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { Point } from './chart-frame.ts';
import { type ChartLayout, chartRanges, layoutChart, roundAt } from './chart-layout.ts';
import { guideOf, marksOf, yarnNotes } from './chart-text.ts';
import { ChartDrawing } from './chart.tsx';
import { Icon } from './icons.tsx';
import { Legend } from './stitch-mark.tsx';
import { clampZoom, wholeOf, type Zoom, zoomAt } from './zoom.ts';

/** 1 つの部品の記号図。部品を替えるときは、`key` を付けて作り直す */
export function PartChart({ pattern, part }: { pattern: Pattern; part: Part }) {
  const [selected, setSelected] = useState(1);
  const { expanded, ranges, described } = useMemo(() => {
    const expanded = expandPart(pattern, part.id);
    return {
      expanded,
      ranges: expanded ? chartRanges(expanded) : [],
      described: describePart(pattern, part.id) ?? [],
    };
  }, [pattern, part]);
  /** 目が多い部品は、選んだ段の入る範囲だけを描く */
  const range = ranges.find(({ to }) => selected <= to);
  const layout = useMemo(
    () => (expanded && range ? layoutChart(expanded, range) : null),
    [expanded, range],
  );
  const colors = useMemo(
    () => new Map(pattern.yarns.map(({ id, color }) => [id, color])),
    [pattern],
  );
  const round = described[selected - 1];
  if (!layout || !range || !round) return null;
  const marks: Mark[] = marksOf([layout]);
  return (
    <>
      {ranges.length > 1 && (
        <label className="field chart-range">
          描く段（目が多いので、分けて出します）
          <span className="select">
            <select
              value={range.from}
              onChange={(event) => {
                setSelected(Number(event.target.value));
              }}
            >
              {ranges.map(({ from, to }) => (
                <option key={from} value={from}>
                  {from === to ? from : `${String(from)}〜${String(to)}`} 段目
                </option>
              ))}
            </select>
            <Icon name="down" />
          </span>
        </label>
      )}
      <ZoomChart
        key={range.from}
        name={part.name}
        layout={layout}
        colors={colors}
        selected={selected}
        onSelect={setSelected}
      />
      <div className="round-picker" role="group" aria-label="段を選ぶ">
        <button
          type="button"
          aria-label="前の段へ"
          disabled={selected === 1}
          onClick={() => {
            setSelected(selected - 1);
          }}
        >
          <Icon name="back" />
        </button>
        <div role="status">
          <strong>
            {selected} 段目、{round.stitches} 目
          </strong>
          <span>{round.text}</span>
          {round.yarnChanges.map((change) => (
            <small key={change.stitch}>{change.text}</small>
          ))}
          {round.moreYarnChanges > 0 && (
            <small>ほかに {round.moreYarnChanges} 回、糸を替える</small>
          )}
        </div>
        <button
          type="button"
          aria-label="次の段へ"
          disabled={selected === part.rounds.length}
          onClick={() => {
            setSelected(selected + 1);
          }}
        >
          <Icon name="next" />
        </button>
      </div>
      <Legend marks={marks} />
      <small>
        {guideOf(layout)}
        {yarnNotes(pattern, part, layout.main, range)
          .map((note) => `${note}。`)
          .join('')}
      </small>
    </>
  );
}

/** 指が動いても、押しただけとみなす長さ (px) */
const TAP = 6;
const KEYS: Partial<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/** 指・マウス・キーボードで、拡大して動かせる図。押した所の段を選ぶ */
function ZoomChart(props: {
  name: string;
  layout: ChartLayout;
  colors: ReadonlyMap<string, string>;
  selected: number;
  onSelect: (round: number) => void;
}) {
  const { layout, selected } = props;
  const { box, rounds } = layout;
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(358);
  const [zoom, setZoom] = useState<Zoom>(() => wholeOf(box));
  /** 触れている指と、触れた所からの動き */
  const pointers = useRef(new Map<number, Point>());
  const moved = useRef(0);

  const height = Math.round(Math.min(Math.max((width * box.height) / box.width, 220), width));
  const unit = Math.min(width / box.width, height / box.height);
  const scale = unit * zoom.scale;
  const change = (update: (zoom: Zoom) => Zoom) => {
    setZoom((current) => clampZoom(update(current), box, unit));
  };
  /** 画面の点を、図の中の点に直す */
  const pointAt = (at: Point, rect: Pick<DOMRect, 'left' | 'top'>, view: Zoom): Point => ({
    x: view.x + (at.x - rect.left - width / 2) / (unit * view.scale),
    y: view.y + (at.y - rect.top - height / 2) / (unit * view.scale),
  });
  const zoomBy = (factor: number, at?: Point) => {
    const rect = frame.current?.getBoundingClientRect();
    setZoom((view) => zoomAt(view, factor, at && rect ? pointAt(at, rect, view) : view, box, unit));
  };
  const zoomByRef = useRef(zoomBy);
  useLayoutEffect(() => {
    zoomByRef.current = zoomBy;
  });

  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth > 0) setWidth(element.clientWidth);
    });
    observer.observe(element);
    // ホイールだけならページを送る。つまむ動きと、Ctrl か ⌘ を押したホイールで拡大する
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const step = Math.min(Math.max(event.deltaY, -50), 50);
      zoomByRef.current(Math.exp(-step / 100), { x: event.clientX, y: event.clientY });
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      observer.disconnect();
      element.removeEventListener('wheel', onWheel);
    };
  }, []);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (pointers.current.size === 0) moved.current = 0;
    else moved.current = Infinity;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    // 枠の外で離しても、離したことが分かるようにする
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const before = pointers.current.get(event.pointerId);
    if (!before) return;
    const now = { x: event.clientX, y: event.clientY };
    const [dx, dy] = [now.x - before.x, now.y - before.y];
    const other = [...pointers.current].find(([id]) => id !== event.pointerId)?.[1];
    pointers.current.set(event.pointerId, now);
    moved.current += Math.hypot(dx, dy);
    if (other) {
      const far = (one: Point) => Math.max(20, Math.hypot(one.x - other.x, one.y - other.y));
      zoomBy(far(now) / far(before), { x: (now.x + other.x) / 2, y: (now.y + other.y) / 2 });
    }
    // 2 本の指では、真ん中が動いた分だけ送る
    const share = other ? 2 : 1;
    change((view) => ({
      ...view,
      x: view.x - dx / share / (unit * view.scale),
      y: view.y - dy / share / (unit * view.scale),
    }));
  };
  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.delete(event.pointerId) || event.type !== 'pointerup') return;
    if (moved.current > TAP) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const round = roundAt(layout, pointAt({ x: event.clientX, y: event.clientY }, rect, zoom));
    if (round !== null) props.onSelect(round);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const way = KEYS[event.key];
    // 全体が見えている間は、矢印でページを送れるようにしておく
    if (way && zoom.scale > 1) {
      change((view) => ({
        ...view,
        x: view.x + (way[0] * box.width) / view.scale / 8,
        y: view.y + (way[1] * box.height) / view.scale / 8,
      }));
    } else if (event.key === '+' || event.key === '=') zoomBy(1.5);
    else if (event.key === '-') zoomBy(1 / 1.5);
    else if (event.key === '0') setZoom(wholeOf(box));
    else return;
    event.preventDefault();
  };

  const [first, last] = [rounds[0]?.round ?? 1, rounds.at(-1)?.round ?? 1];
  const seen = { width: width / scale, height: height / scale };
  return (
    <div className={layout.frame.round ? 'chart' : 'chart flat'}>
      <div
        ref={frame}
        className={zoom.scale > 1 ? 'chart-frame zoomed' : 'chart-frame'}
        role="group"
        tabIndex={0}
        aria-label={`${props.name}の記号図。+ と - で大きさを変え、矢印で動かせます`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onKeyDown={onKeyDown}
      >
        <svg
          role="img"
          aria-label={`${String(first)}〜${String(last)} 段の記号図。${String(selected)} 段目を選んでいます`}
          width={width}
          height={height}
          viewBox={[
            zoom.x - seen.width / 2,
            zoom.y - seen.height / 2,
            seen.width,
            seen.height,
          ].join(' ')}
        >
          <ChartDrawing
            layout={layout}
            colors={props.colors}
            unit={scale}
            text={11}
            selected={selected}
          />
        </svg>
      </div>
      <div className="zoom-buttons">
        <button
          type="button"
          aria-label="図を小さく"
          disabled={zoom.scale <= 1}
          onClick={() => {
            zoomBy(1 / 1.5);
          }}
        >
          <Icon name="minus" />
        </button>
        <button
          type="button"
          aria-label="図を大きく"
          onClick={() => {
            zoomBy(1.5);
          }}
        >
          <Icon name="plus" />
        </button>
      </div>
      {unit < 8 && <small>記号が小さいときは、＋で大きくして、指かマウスで動かせます。</small>}
    </div>
  );
}

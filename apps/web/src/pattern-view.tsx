import {
  describePart,
  describePlacements,
  expandPart,
  groupRounds,
  type Part,
  type Pattern,
  type RoundGroup,
  summarizeMaterials,
} from '@amizu/pattern';
import { useMemo, useState } from 'react';
import { PartChart } from './chart-view.tsx';
import { Icon } from './icons.tsx';
import { Alert, Link, LoadFailed, Loading } from './parts.tsx';
import { loadPattern, patternKey } from './pattern-data.ts';
import { MODES, stripOf, STUFFINGS } from './pattern-text.ts';
import { Legend, StitchMark } from './stitch-mark.tsx';
import { useLoaded } from './use-loaded.ts';

/** 版の画面のパス。いちばん新しい版は、番号を付けない */
export const patternBase = (workId: string, number: number, latest: number) =>
  number === latest ? `/works/${workId}` : `/works/${workId}/versions/${String(number)}`;

/** 1 つの版の編み図 (表か記号図)。版が変わるときは、`key` を付けて作り直す */
export function PatternView(props: { workId: string; number: number; latest: number }) {
  const { workId, number, latest } = props;
  const { result, retry } = useLoaded(loadPattern, patternKey(workId, number));
  if (result.state === 'loading') return <Loading />;
  if (result.state === 'failed') return <LoadFailed message={result.message} retry={retry} />;
  const { version, pattern } = result.value;
  const isOld = number !== latest;
  const base = patternBase(workId, number, latest);
  const materials = (
    <Link to={`${base}/materials`} className="button secondary">
      材料を見る
    </Link>
  );
  const confirmed = version.confirmedAt !== null;
  return (
    <>
      {confirmed && (
        <p className="confirmed" role="status">
          <Icon name="check" />
          <strong>版 {number} を確定しました</strong>
        </p>
      )}
      {isOld && (
        <p className="old-version">
          前の版を見ています。
          <Link to={`/works/${workId}/pattern`}>いまの版（版 {latest}）を見る</Link>
        </p>
      )}
      {pattern === null ? (
        <Unreadable />
      ) : (
        <>
          {confirmed && (
            <>
              <p>印刷するか、PDF で保存しておくと、編むときに手元で見られます。</p>
              <Link to={`${base}/print`} className="button">
                <Icon name="print" />
                編み図を印刷
              </Link>
              {materials}
            </>
          )}
          <Rounds pattern={pattern} workId={workId} number={number} />
          {!confirmed && (
            <div className="pane-footer">
              {materials}
              <Link to={`${base}/print`} className="button print-link">
                <Icon name="print" />
                印刷
              </Link>
            </div>
          )}
        </>
      )}
    </>
  );
}

export const Unreadable = () => (
  <Alert title="この編み図を表示できませんでした">
    画面を読み込み直してください。直らなければ、エージェントに編み図を書き直してもらってください。
  </Alert>
);

function Rounds(props: { pattern: Pattern; workId: string; number: number }) {
  const { pattern } = props;
  const [index, setIndex] = useState(0);
  const [view, setView] = useState<'table' | 'chart'>('table');
  const counts = useMemo(
    () => new Map(summarizeMaterials(pattern).parts.map(({ id, count }) => [id, count])),
    [pattern],
  );
  const part = pattern.parts[index];
  if (!part) return null;
  const countOf = ({ id }: Part) => counts.get(id) ?? 1;
  return (
    <>
      <div className="view-switch" role="group" aria-label="表し方">
        {(['table', 'chart'] as const).map((one) => (
          <button
            key={one}
            type="button"
            aria-pressed={one === view}
            onClick={() => {
              setView(one);
            }}
          >
            {one === 'table' ? '表' : '記号図'}
          </button>
        ))}
      </div>
      <div className="part-tabs" role="group" aria-label="部品">
        {pattern.parts.map((one, i) => (
          <button
            key={one.id}
            type="button"
            aria-pressed={i === index}
            onClick={() => {
              setIndex(i);
            }}
          >
            {one.name}
            {countOf(one) > 1 && ` ×${String(countOf(one))}`}
          </button>
        ))}
      </div>
      <div className="part-title">
        <div>
          <h2>{part.name}</h2>
          <span>
            {countOf(part)} 個、{part.rounds.length} 段
          </span>
          <small>
            {STUFFINGS[part.stuffing]}、{MODES[part.mode]}
          </small>
        </div>
        <Link to={`/works/${props.workId}/versions`} className="version-link">
          <Icon name="clock" size={18} />版 {props.number}
        </Link>
      </div>
      {view === 'table' ? (
        <PartTable key={part.id} pattern={pattern} part={part} />
      ) : (
        <PartChart key={part.id} pattern={pattern} part={part} />
      )}
    </>
  );
}

function PartTable({ pattern, part }: { pattern: Pattern; part: Part }) {
  const { groups, yarns } = useMemo(
    () => ({
      groups: groupRounds(describePart(pattern, part.id) ?? []),
      /** 段ごとの、目の糸 */
      yarns: (expandPart(pattern, part.id)?.rounds ?? []).map(({ stitches }) =>
        stitches.map(({ yarn }) => yarn),
      ),
    }),
    [pattern, part],
  );
  const colors = new Map(pattern.yarns.map(({ id, color }) => [id, color]));
  const marks = [...new Set(groups.map(({ mark }) => mark))];
  const places = describePlacements(pattern, part.placements);
  return (
    <>
      <table className="rounds">
        <thead>
          <tr>
            <th scope="col">段</th>
            <th scope="col">目数</th>
            <th scope="col">編み方</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((group) => (
            <Row
              key={group.round}
              group={group}
              yarns={yarns[group.round - 1] ?? []}
              colors={colors}
            />
          ))}
        </tbody>
      </table>
      {places.length > 0 && (
        <div className="places">
          <strong>付ける所</strong>
          <ul>
            {places.map((place, i) => (
              // 部品の名前は重なってよいので、同じ文が並びうる
              <li key={i}>{place}</li>
            ))}
          </ul>
        </div>
      )}
      <Legend marks={marks} />
    </>
  );
}

function Row(props: { group: RoundGroup; yarns: string[]; colors: ReadonlyMap<string, string> }) {
  const { round, last, stitches, mark, text, yarnChanges, moreYarnChanges } = props.group;
  return (
    <tr>
      <th scope="row">{round === last ? round : `${String(round)}〜${String(last)}`}</th>
      <td>{stitches}</td>
      <td>
        <span className="how">
          <StitchMark mark={mark} label />
          <span>{text}</span>
        </span>
        <Strip yarns={props.yarns} colors={props.colors} />
        {yarnChanges.map((change) => (
          <small key={change.stitch}>{change.text}</small>
        ))}
        {moreYarnChanges > 0 && <small>ほかに {moreYarnChanges} 回、糸を替える</small>}
      </td>
    </tr>
  );
}

const PITCH = 5.3;
/** 目数と糸の色を、編み目の形で見せる飾り */
function Strip({ yarns, colors }: { yarns: string[]; colors: ReadonlyMap<string, string> }) {
  const runs = stripOf(yarns);
  const width = runs.reduce((sum, { count }) => sum + count, 0) * PITCH;
  return (
    <svg
      className="strip"
      aria-hidden="true"
      width={width}
      height={12}
      viewBox={`0 0 ${String(width)} 12`}
    >
      {runs.map(({ yarn, from, count }) => (
        <path
          key={from}
          stroke={colors.get(yarn)}
          d={Array.from(
            { length: count },
            (_, i) => `M${(0.6 + (from + i) * PITCH).toFixed(1)} 2l2 7l2 -7`,
          ).join('')}
        />
      ))}
    </svg>
  );
}

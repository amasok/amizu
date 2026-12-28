import type { Work } from '@amizu/contract';
import { assemblePattern, type Part, type Pattern, summarizeMaterials } from '@amizu/pattern';
import { useMemo, useState } from 'react';
import { Icon } from '../icons.tsx';
import { Link } from '../parts.tsx';
import { Legend } from '../stitch-mark.tsx';
import { sizeText } from '../work-text.ts';
import { partColor } from './accessories.ts';
import { calculatedText, jointsOf, type Mark, noticesOf } from './labels.ts';
import { type Hit, type Mode, onlyPart } from './model.ts';
import { SolidView } from './solid-view.tsx';
import { describeStitch, marksIn } from './symbols.ts';
import { DIRECTIONS } from './views.ts';

const MODES: readonly [Mode, string][] = [
  ['yarn', '糸の色'],
  ['part', '部品の色'],
  ['symbol', '記号'],
];
const NONE: readonly Mark[] = [];

/** 登録した寸法の呼び名。編み物でなければ、作りたい大きさと比べる */
const registeredOf = ({ sourceKind, size, target }: Work): [string, string] =>
  sourceKind === 'crochet'
    ? ['登録した実寸', sizeText(size)]
    : target && sizeText(target.size)
      ? ['目標の大きさ', sizeText(target.size)]
      : ['もとの大きさ', sizeText(size)];

/** 作品 1 つの立体 */
export function SolidPane(props: {
  work: Work;
  pattern: Pattern;
  /** 見比べる画面。写真がなければ null */
  compareTo: string | null;
  /** 部品の表か記号図へ移る */
  onOpen: (part: string, view: 'table' | 'chart') => void;
}) {
  const { work, pattern, onOpen } = props;
  const assembly = useMemo(() => assemblePattern(pattern), [pattern]);
  const [mode, setMode] = useState<Mode>('yarn');
  const [selected, setSelected] = useState<string | null>(null);
  const [mark, setMark] = useState<StitchMark | null>(null);
  const joints = useMemo(
    () => (selected !== null || mode === 'part' ? jointsOf(pattern, assembly, selected) : NONE),
    [pattern, assembly, selected, mode],
  );
  const marks = useMemo(() => (mark ? [mark] : joints), [mark, joints]);
  const symbols = useMemo(() => marksIn(assembly.shapes), [assembly]);
  const part = pattern.parts.find(({ id }) => id === selected);
  const isPlain = assembly.detail === 'surface';
  const [registeredName, registered] = registeredOf(work);

  const select = (id: string | null) => {
    setSelected(id);
    setMark(null);
  };
  const onHit = (hit: Hit | null) => {
    const id = hit ? (assembly.pieces[hit.piece]?.part ?? null) : null;
    const next = mode === 'symbol' ? markOf(pattern, assembly, hit) : null;
    if (next) {
      setSelected(id);
      setMark(next);
    } else select(id === selected ? null : id);
  };
  return (
    <>
      <SolidView
        name={work.name}
        pattern={pattern}
        assembly={assembly}
        mode={mode}
        // 1 目を見ている間は、まわりの目も読めるように、ほかの部品を薄くしない
        part={mark ? null : selected}
        marks={marks}
        home={DIRECTIONS.front}
        onHit={onHit}
        instead={
          <button
            type="button"
            className="button"
            onClick={() => {
              onOpen(selected ?? pattern.parts[0]?.id ?? '', 'table');
            }}
          >
            編み図の表を見る
          </button>
        }
      />
      <div className="view-switch" role="group" aria-label="見せ方">
        {MODES.map(([one, name]) => (
          <button
            key={one}
            type="button"
            aria-pressed={one === mode}
            onClick={() => {
              setMode(one);
              // 1 目を見るために選んだ部品は、ほかの見せ方には持ち越さない
              if (mark) select(null);
            }}
          >
            {name}
          </button>
        ))}
      </div>
      {part && (
        <PartPanel
          pattern={pattern}
          part={part}
          detail={mark?.detail}
          onOpen={onOpen}
          onClose={() => {
            select(null);
          }}
        />
      )}
      {mode === 'symbol' ? (
        <>
          <Legend marks={symbols} />
          {!isPlain && <p className="solid-text">目を押すと、部品・段・何目めかが出ます。</p>}
        </>
      ) : (
        <Swatches pattern={pattern} mode={mode} selected={selected} onSelect={select} />
      )}
      <dl className="solid-sizes">
        <div>
          <dt>計算した大きさ</dt>
          <dd>{calculatedText(assembly.size)}</dd>
        </div>
        {registered && (
          <div>
            <dt>{registeredName}</dt>
            <dd>{registered}</dd>
          </div>
        )}
      </dl>
      {noticesOf(assembly).map((notice) => (
        <p key={notice} className="old-version">
          {notice}
        </p>
      ))}
      {mode === 'symbol' ? (
        <div className="pane-footer">
          <button
            type="button"
            className="button secondary"
            onClick={() => {
              onOpen(selected ?? pattern.parts[0]?.id ?? '', 'chart');
            }}
          >
            平らな記号図で見る
          </button>
        </div>
      ) : (
        props.compareTo !== null && (
          <div className="pane-footer">
            <Link to={props.compareTo} className="button">
              写真と見比べる
            </Link>
          </div>
        )
      )}
    </>
  );
}

interface StitchMark extends Mark {
  /** 編み方も入れた説明 */
  detail: string;
}
/** 押した目に出す印 */
function markOf(
  pattern: Pattern,
  assembly: ReturnType<typeof assemblePattern>,
  hit: Hit | null,
): StitchMark | null {
  const piece = hit && assembly.pieces[hit.piece];
  const shape = piece && assembly.shapes[piece.shape];
  if (!hit || hit.stitch === null || !shape) return null;
  const name = pattern.parts[piece.shape]?.name ?? '';
  const { where, how } = describeStitch(shape, hit.stitch);
  return {
    key: `stitch ${String(hit.piece)} ${String(hit.stitch)}`,
    point: hit.point,
    except: null,
    text: `${name} ${where}`,
    detail: `${name} ${where}、${how}`,
  };
}

function PartPanel(props: {
  pattern: Pattern;
  part: Part;
  /** 押した目の説明 */
  detail: string | undefined;
  onOpen: (part: string, view: 'table' | 'chart') => void;
  onClose: () => void;
}) {
  const { pattern, part, detail, onOpen } = props;
  const count = summarizeMaterials(pattern).parts.find(({ id }) => id === part.id)?.count ?? 1;
  return (
    <section className="solid-part" aria-label="選んだ部品">
      <div role="status">
        <strong>{detail ?? part.name}</strong>
        {detail === undefined && (
          <span>
            {count} 個、{part.rounds.length} 段
          </span>
        )}
      </div>
      {(['table', 'chart'] as const).map((view) => (
        <button
          key={view}
          type="button"
          aria-label={view === 'table' ? `${part.name}の表` : `${part.name}の記号図`}
          onClick={() => {
            onOpen(part.id, view);
          }}
        >
          {view === 'table' ? '表' : '記号図'}
        </button>
      ))}
      <button type="button" aria-label="部品を選ぶのをやめる" onClick={props.onClose}>
        <Icon name="close" size={18} />
      </button>
    </section>
  );
}

const Dot = ({ color }: { color: string }) => (
  <svg aria-hidden="true" width={16} height={16} viewBox="0 0 16 16">
    <circle cx={8} cy={8} r={7.5} fill={color} />
  </svg>
);

/** 色の見本。部品の色では、押して部品を選べる */
function Swatches(props: {
  pattern: Pattern;
  mode: Mode;
  selected: string | null;
  onSelect: (part: string | null) => void;
}) {
  const { pattern, selected, onSelect } = props;
  if (props.mode === 'yarn') {
    return (
      <ul className="swatches" aria-label="糸">
        {pattern.yarns.map(({ id, name, color }) => (
          <li key={id}>
            <Dot color={color} />
            {name}
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div className="swatches" role="group" aria-label="部品を選ぶ">
      {pattern.parts.map(({ id, name }, index) => (
        <button
          key={id}
          type="button"
          aria-pressed={id === selected}
          onClick={() => {
            onSelect(id === selected ? null : id);
          }}
        >
          <Dot color={partColor(index)} />
          {name}
        </button>
      ))}
    </div>
  );
}

/** 部品 1 つの、立体の記号図 */
export function PartSolid({ pattern, part }: { pattern: Pattern; part: Part }) {
  const { alone, assembly } = useMemo(() => {
    const alone = onlyPart(pattern, part.id);
    return { alone, assembly: assemblePattern(alone) };
  }, [pattern, part]);
  const [mark, setMark] = useState<StitchMark | null>(null);
  const marks = useMemo(() => (mark ? [mark] : NONE), [mark]);
  const symbols = useMemo(() => marksIn(assembly.shapes), [assembly]);
  return (
    <>
      <SolidView
        name={part.name}
        pattern={alone}
        assembly={assembly}
        mode="symbol"
        marks={marks}
        home={DIRECTIONS.front}
        onHit={(hit) => {
          setMark(markOf(alone, assembly, hit));
        }}
        instead={<p>表と記号図は、上で切り替えて見られます。</p>}
      />
      <p className="solid-text" role="status">
        {mark?.detail ??
          (assembly.detail === 'stitches' ? '目を押すと、何段目の何目めかが出ます。' : '')}
      </p>
      <Legend marks={symbols} />
      {noticesOf(assembly).map((notice) => (
        <p key={notice} className="old-version">
          {notice}
        </p>
      ))}
    </>
  );
}

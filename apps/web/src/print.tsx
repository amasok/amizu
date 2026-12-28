import type { Photo, Version, Work } from '@amizu/contract';
import {
  describePart,
  expandPart,
  groupRounds,
  type Pattern,
  STITCH_NAMES,
  summarizeMaterials,
} from '@amizu/pattern';
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { guideOf, marksOf, yarnNotes } from './chart-text.ts';
import { ChartDrawing } from './chart.tsx';
import { Icon } from './icons.tsx';
import { photoUrl } from './offline/photos.ts';
import { Header, LoadFailed, Loading } from './parts.tsx';
import { loadWorkAndPattern, patternKey } from './pattern-data.ts';
import { assemblySteps, MODES, STUFFINGS, toolsText } from './pattern-text.ts';
import { Unreadable } from './pattern-view.tsx';
import {
  type Block,
  type ChartTile,
  chartTiles,
  chunkText,
  type Page,
  paginate,
  PRINT_STITCHES,
  RUNNING,
} from './print-pages.ts';
import { StitchMark } from './stitch-mark.tsx';
import { useLoaded } from './use-loaded.ts';
import { useMounted } from './use-mounted.ts';
import { type Picture, usePicture } from './use-picture.ts';
import { gaugeText, sizeText } from './work-text.ts';

/** @param number 省くと、いちばん新しい版 */
export function PrintPage({ id, number }: { id: string; number: number | undefined }) {
  const { result, retry } = useLoaded(loadWorkAndPattern, patternKey(id, number));
  const back =
    number === undefined ? `/works/${id}/pattern` : `/works/${id}/versions/${String(number)}`;
  const ready = result.state === 'ready' ? result.value : null;
  if (ready?.loaded?.pattern) {
    const { work, loaded } = ready;
    return (
      <PrintSet work={work} version={loaded.version} pattern={ready.loaded.pattern} back={back} />
    );
  }
  return (
    <>
      <Header title="印刷" back={back} />
      <main>
        {result.state === 'loading' ? (
          <Loading />
        ) : result.state === 'failed' ? (
          <LoadFailed message={result.message} retry={retry} />
        ) : ready?.loaded ? (
          <Unreadable />
        ) : (
          <p>まだ編み図がありません。</p>
        )}
      </main>
    </>
  );
}

type SectionId = 'photos' | 'materials' | 'tables' | 'charts' | 'assembly';

/** 紙に置く 1 かたまりの中身。`rows` の間でだけ分けられる */
interface Content {
  key: string;
  section: SectionId;
  title: string;
  /** 題の横の小さな字 */
  note?: string;
  /** 題の下の説明 */
  about?: string;
  body:
    | { type: 'table'; rows: ReactNode[][] }
    | { type: 'list' | 'steps'; rows: ReactNode[] }
    | { type: 'chart'; tile: ChartTile; colors: ReadonlyMap<string, string> };
}

const isWide = ({ body }: Content) => body.type === 'chart' && body.tile.wide;

/** 図の見出しに入れる、糸の説明の長さ */
const SHORT_NOTE = 40;

/** 編み図から、紙に置くものを全部作る。どれを入れるかは、後で選ぶ */
function contentsOf(pattern: Pattern): Content[] {
  const { parts, yarns } = pattern;
  const counts = new Map(summarizeMaterials(pattern).parts.map(({ id, count }) => [id, count]));
  const colors = new Map(yarns.map(({ id, color }) => [id, color]));
  const nameOf = (yarn: string | undefined) => yarns.find(({ id }) => id === yarn)?.name ?? '';

  const described = parts.map(({ id }) => describePart(pattern, id) ?? []);
  const tables = parts.map((part, at): Content => {
    const rows = groupRounds(described[at] ?? []).flatMap((group) => {
      const { round, last, stitches, text, yarnChanges, moreYarnChanges } = group;
      const label = round === last ? String(round) : `${String(round)}〜${String(last)}`;
      const texts = chunkText(text);
      return texts.map((chunk, i): ReactNode[] => [
        i === 0 && <span key="box" className="done-box" />,
        i === 0 ? label : '（続き）',
        i === 0 && stitches,
        <>
          {chunk}
          {i === texts.length - 1 && (
            <>
              {yarnChanges.map((change) => (
                <small key={change.stitch}>{change.text}</small>
              ))}
              {moreYarnChanges > 0 && <small>ほかに {moreYarnChanges} 回、糸を替える</small>}
            </>
          )}
        </>,
      ]);
    });
    return {
      key: `table ${part.id}`,
      section: 'tables',
      title: part.name,
      note: [
        `${String(counts.get(part.id) ?? 1)} 個`,
        STUFFINGS[part.stuffing],
        ...(yarns.length > 1 ? [`${nameOf(part.rounds[0]?.yarn)}で始める`] : []),
      ].join('、'),
      ...(part.mode !== 'spiral' && { about: `${MODES[part.mode]}。` }),
      body: { type: 'table', rows },
    };
  });

  let left: number = PRINT_STITCHES;
  const drawn: ChartTile[] = [];
  const charts = parts.flatMap((part, at): Content[] => {
    const stitches = (described[at] ?? []).reduce((sum, round) => sum + round.stitches, 0);
    // 1 目ずつにほどくのは重いので、描く部品だけにする
    const expanded = stitches <= left ? expandPart(pattern, part.id) : null;
    const base = {
      section: 'charts' as const,
      title: part.name,
      note: `${String(counts.get(part.id) ?? 1)} 個、${String(part.rounds.length)} 段`,
    };
    if (!expanded) {
      return [
        {
          ...base,
          key: `chart ${part.id}`,
          body: {
            type: 'list',
            rows: ['目が多いので、記号図は印刷しません。編み図表か、画面の記号図を見てください。'],
          },
        },
      ];
    }
    left -= stitches;
    const tiles = chartTiles(expanded);
    drawn.push(...tiles);
    const whole = { from: 1, to: part.rounds.length };
    const main = tiles[0]?.layout.main ?? '';
    const notes = yarns.length > 1 ? yarnNotes(pattern, part, main, whole) : [];
    // 縞では何十もの段が並ぶ。見出しが図を押し出さないように、行で分けられる別のかたまりにする
    const isLong = notes.join('、').length > SHORT_NOTE;
    const note = [base.note, ...(isLong ? ['帯は糸を替える所'] : notes)].join('、');
    const pictures = tiles.map((tile, i): Content => {
      const { range, sheet, layout } = tile;
      const about = [
        tiles.length > 1 && `${String(range.from)}〜${String(range.to)} 段目。`,
        sheet &&
          `大きいので分けています。上から ${String(sheet.row)}／${String(sheet.rows)}、左から ${String(sheet.column)}／${String(sheet.columns)}。`,
        sheet && layout.frame.round && `いちばん内側が ${String(range.from)} 段目。`,
      ].filter(Boolean);
      return {
        ...base,
        note,
        key: `chart ${part.id} ${String(i)}`,
        ...(about.length > 0 && { about: about.join('') }),
        body: { type: 'chart', tile, colors },
      };
    });
    if (!isLong) return pictures;
    return [
      ...pictures,
      {
        key: `chart ${part.id} yarns`,
        section: 'charts',
        title: `${part.name}の糸`,
        body: { type: 'list', rows: notes },
      },
    ];
  });
  const guides = [...new Set(drawn.map(({ layout }) => guideOf(layout)))];

  const contents: Content[] = [
    {
      key: 'materials',
      section: 'materials',
      title: '材料と付属品',
      body: {
        type: 'list',
        rows: [
          ...materialsOf(pattern).map(({ name, amount }, i) => (
            <span key={i} className="amount">
              <span>{name}</span>
              <span>{amount}</span>
            </span>
          )),
          toolsText('', parts),
        ],
      },
    },
    ...tables,
    {
      key: 'assembly',
      section: 'assembly',
      title: '組み立て',
      body: { type: 'steps', rows: assemblySteps(pattern) },
    },
    ...charts,
    {
      key: 'guide',
      section: 'charts',
      title: '記号の見方',
      body: {
        type: 'list',
        rows: [
          ...marksOf(drawn.map(({ layout }) => layout)).map((mark) => (
            <span key={mark} className="guide-mark">
              <StitchMark mark={mark} />
              {STITCH_NAMES[mark]}
            </span>
          )),
          ...guides,
        ],
      },
    },
  ];
  return contents.filter(({ body }) => body.type === 'chart' || body.rows.length > 0);
}

/** 糸と付属品の、名前と数 */
function materialsOf(pattern: Pattern): { name: string; amount: string }[] {
  const { yarns, accessories } = summarizeMaterials(pattern);
  const text = (count = 0) => count.toLocaleString('ja-JP');
  return [
    ...pattern.yarns.flatMap(({ name }, i) => {
      const { stitches = 0 } = yarns[i] ?? {};
      return stitches > 0 ? [{ name, amount: `${text(stitches)} 目` }] : [];
    }),
    ...pattern.accessories.map(({ kind, name, sizeMm, note }, i) => ({
      name: `${name}${sizeMm === null ? '' : ` ${String(sizeMm)} mm`}${note && `（${note}）`}`,
      amount: `${text(accessories[i]?.count)} ${kind === 'embroidery' ? 'か所' : '個'}`,
    })),
  ];
}
/** 少ない材料は、題の横に続けて書く。長ければ空にして、表と同じ列に 1 つずつ並べる */
const BRIEF = 120;
function briefOf(pattern: Pattern): string {
  const items = materialsOf(pattern).map(({ name, amount }) => `${name} ${amount}`);
  const text = [...items, toolsText('', pattern.parts)].join('、');
  return text.length <= BRIEF ? text : '';
}

/** 画面で測った高さ (px)。題と、分けられる行ごと */
interface Heights {
  first: number;
  blocks: Map<string, { head: number; rows: number[] }>;
}

function measure(root: HTMLElement): Heights {
  const heightOf = (element: Element) => element.getBoundingClientRect().height;
  const blocks = new Map<string, { head: number; rows: number[] }>();
  for (const element of root.querySelectorAll<HTMLElement>('[data-block]')) {
    const rows = [...element.querySelectorAll('[data-row]')].map(heightOf);
    const head = heightOf(element) - rows.reduce((sum, row) => sum + row, 0);
    blocks.set(element.dataset['block'] ?? '', { head, rows });
  }
  const head = root.querySelector('.paper-head');
  return { first: head ? heightOf(head) : 0, blocks };
}

/** 正面を先に。立体を並べるときは 1 枚、描けないときは 2 枚まで */
const chosenPhotos = (photos: readonly Photo[], failed: ReadonlySet<string>, count: number) =>
  photos
    .filter(({ id }) => !failed.has(id))
    .toSorted((a, b) => Number(b.view === 'front') - Number(a.view === 'front'))
    .slice(0, count);

/** 紙では 136 px (36 mm) なので、300 dpi より細かい */
const PICTURE = 544;
/** 正面から見た立体。描き終わるまでは、場所だけを取っておく */
const Solid = ({ picture, name }: { picture: Picture; name: string }) =>
  picture.state === 'ready' ? (
    <img src={picture.url} alt={`${name}の立体`} />
  ) : picture.state === 'drawing' ? (
    <span className="picture" />
  ) : null;

/** 写真 1 枚を待つ長さ。これを過ぎたら、写真を入れずに進む */
const PHOTO_WAIT = 15_000;
const inTime = async (reading: Promise<unknown>) => {
  let timer: number | undefined;
  const late = new Promise<false>((resolve) => {
    timer = window.setTimeout(resolve, PHOTO_WAIT, false);
  });
  const ready = await Promise.race([
    reading.then(
      () => true,
      () => false,
    ),
    late,
  ]);
  window.clearTimeout(timer);
  return ready;
};

function PrintSet(props: { work: Work; version: Version; pattern: Pattern; back: string }) {
  const { work, version, pattern, back } = props;
  const [off, setOff] = useState<ReadonlySet<SectionId>>(new Set());
  /** 読めた写真の URL */
  const [urls, setUrls] = useState<ReadonlyMap<string, string>>(new Map());
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [heights, setHeights] = useState<Heights | null>(null);
  const measured = useRef<HTMLDivElement>(null);
  const papers = useRef<HTMLOListElement>(null);
  const isMounted = useMounted();
  const { contents, brief } = useMemo(() => {
    const brief = briefOf(pattern);
    const all = contentsOf(pattern);
    return { brief, contents: brief ? all.filter(({ key }) => key !== 'materials') : all };
  }, [pattern]);

  const picture = usePicture(pattern, PICTURE);
  const hasSolid = picture.state !== 'failed';
  const photos = off.has('photos') ? [] : chosenPhotos(work.photos, failed, hasSolid ? 1 : 2);
  const shownPhotos = photos.map(({ id }) => id).join();
  useEffect(() => {
    let current = true;
    for (const id of shownPhotos.split(',').filter(Boolean)) {
      photoUrl(work.id, id).then(
        (url) => {
          if (current) setUrls((before) => new Map(before).set(id, url));
        },
        () => {
          if (current) setFailed((before) => new Set(before).add(id));
        },
      );
    }
    return () => {
      current = false;
    };
  }, [work.id, shownPhotos]);
  const shownBrief = off.has('materials') ? '' : brief;
  useLayoutEffect(() => {
    if (measured.current) setHeights(measure(measured.current));
  }, [contents, shownPhotos, shownBrief, picture.state, off]);

  const { accessories, parts } = pattern;
  const sections: { id: SectionId; name: string; note: string }[] = [
    ...(hasSolid
      ? work.photos.length > 0
        ? [{ id: 'photos' as const, name: '写真と 3D', note: '正面を 1 つずつ' }]
        : [{ id: 'photos' as const, name: '3D', note: '正面から見た立体' }]
      : work.photos.length > 0
        ? [{ id: 'photos' as const, name: '写真', note: '正面を先に、2 枚まで' }]
        : []),
    {
      id: 'materials',
      name: '材料と付属品',
      note: ['糸', '道具', accessories.length > 0 && '付属品'].filter(Boolean).join('、'),
    },
    { id: 'tables', name: '編み図表', note: '段ごとの目数と編み方、印を付ける欄' },
    { id: 'charts', name: '記号図', note: `${String(parts.length)} 種類の部品すべて` },
    ...(contents.some(({ section }) => section === 'assembly')
      ? [{ id: 'assembly' as const, name: '組み立て', note: '付ける順番と位置' }]
      : []),
  ];
  const isNone = sections.every(({ id }) => off.has(id));
  const isDrawing = !off.has('photos') && picture.state === 'drawing';

  const shown = contents.filter(({ section }) => !off.has(section));
  const firstChart = off.has('tables')
    ? undefined
    : shown.find(({ section }) => section === 'charts');
  const pages = heights
    ? paginate(
        shown.map((content): Block => {
          const { head = 0, rows = [] } = heights.blocks.get(content.key) ?? {};
          return {
            key: content.key,
            wide: isWide(content),
            fresh: content === firstChart,
            head,
            rows,
          };
        }),
        heights.first,
        RUNNING,
      )
    : [];

  /** 紙に置いた写真を、絵になるまで待つ */
  const showPhoto = async (image: HTMLImageElement, id: string) => {
    if (!image.src) {
      const url = await photoUrl(work.id, id);
      flushSync(() => {
        setUrls((before) => new Map(before).set(id, url));
      });
    }
    await image.decode();
  };
  const print = async () => {
    setBusy(true);
    const lost = new Set(failed);
    // 読めない写真を外すと、次の写真が代わりに入る。出ている写真が全部読めるまでくり返す
    for (let settled = false; !settled;) {
      const images = [
        ...(papers.current?.querySelectorAll<HTMLImageElement>('img[data-photo]') ?? []),
      ];
      const ready = await Promise.all(
        images.map((image) => inTime(showPhoto(image, image.dataset['photo'] ?? ''))),
      );
      if (!isMounted()) return;
      images.forEach((image, i) => {
        if (!ready[i]) lost.add(image.dataset['photo'] ?? '');
      });
      settled = ready.every(Boolean);
      flushSync(() => {
        setFailed(new Set(lost));
      });
    }
    const solid = papers.current?.querySelector<HTMLImageElement>('img:not([data-photo])');
    if (solid) await inTime(solid.decode());
    if (!isMounted()) return;
    flushSync(() => {
      setBusy(false);
    });
    window.print();
  };

  const state = version.confirmedAt === null ? '確認中' : '確定';
  const isOld = version.number !== work.latestVersion?.number;
  const versionText = `版 ${String(version.number)}（${isOld ? '前の版、' : ''}${state}）`;
  const size = sizeText(work.size);
  const head = (
    <header className="paper-head">
      {photos.map(({ id }) => (
        <img key={id} data-photo={id} src={urls.get(id)} alt={`${work.name}の写真`} />
      ))}
      {!off.has('photos') && <Solid picture={picture} name={work.name} />}
      <div>
        <h1>{work.name}</h1>
        <p>{versionText}</p>
        {size && <p>大きさ {size}</p>}
        <p>
          {work.hookSize && `かぎ針 ${work.hookSize}、`}ゲージ {gaugeText(pattern.gauge)}
        </p>
        {shownBrief && <p>{shownBrief}</p>}
      </div>
    </header>
  );
  return (
    <>
      <Header title="印刷" note={`${work.name}、版 ${String(version.number)}`} back={back} />
      <ol ref={papers} className="papers" aria-label="紙の見本">
        {pages.map((page, i) => (
          <li key={i} className="paper">
            <div inert>
              {i === 0 ? (
                head
              ) : (
                <Running
                  title={isCharts(page) ? `${work.name}\u3000記号図` : work.name}
                  note={`${versionText}、${String(i + 1)} / ${String(pages.length)} ページ`}
                />
              )}
              {page.map(({ key, from, to, x, y }) => {
                const content = contents.find((one) => one.key === key);
                return (
                  content && (
                    <div
                      key={`${key} ${String(from)}`}
                      className="piece"
                      style={{ left: x, top: y }}
                    >
                      <ContentView content={content} from={from} to={to} />
                    </div>
                  )
                );
              })}
            </div>
          </li>
        ))}
      </ol>
      <main className="print-set">
        <div className="heading">
          <h2>入れるもの</h2>
          <span role="status">
            {isNone ? '選んでください' : `A4 で ${String(pages.length)} 枚`}
          </span>
        </div>
        <ul>
          {sections.map(({ id, name, note }) => (
            <li key={id}>
              <label>
                <input
                  type="checkbox"
                  aria-label={name}
                  disabled={busy}
                  checked={!off.has(id)}
                  onChange={(event) => {
                    const next = new Set(off);
                    if (event.target.checked) next.delete(id);
                    else next.add(id);
                    setOff(next);
                  }}
                />
                <span>
                  <strong>{name}</strong>
                  <small>{note}</small>
                </span>
              </label>
            </li>
          ))}
        </ul>
        {failed.size > 0 && <p role="alert">読めない写真があったので、入れていません。</p>}
        {!hasSolid && <p role="alert">3D を描けなかったので、入れていません。</p>}
      </main>
      <footer>
        <button
          type="button"
          className="button"
          disabled={busy || isNone || !heights || isDrawing}
          onClick={() => void print()}
        >
          <Icon name="print" />
          {busy ? '写真を読み込んでいます…' : isDrawing ? '3D を描いています…' : '印刷する'}
        </button>
      </footer>
      <div ref={measured} className="measure" inert>
        {head}
        {contents.map((content) => (
          <ContentView key={content.key} content={content} measuring />
        ))}
      </div>
    </>
  );
}

const isCharts = (page: Page) =>
  page.every(({ key }) => key.startsWith('chart ') || key === 'guide');

const Running = ({ title, note }: { title: string; note: string }) => (
  <header className="paper-head running">
    <h1>{title}</h1>
    <span>{note}</span>
  </header>
);

const COLUMNS = ['済', '段', '目数', '編み方'];

/** @param measuring 高さを測るだけなら、図の中身は描かない */
function ContentView(props: { content: Content; from?: number; to?: number; measuring?: boolean }) {
  const { content, from = 0, to, measuring = false } = props;
  const { key, title, note, about, body } = content;
  return (
    <section
      className={isWide(content) ? 'block wide' : 'block'}
      data-block={measuring ? key : undefined}
    >
      <h2>
        {title}
        {note && <span>{note}</span>}
        {from > 0 && <span>（続き）</span>}
      </h2>
      {about && <p>{about}</p>}
      {body.type === 'chart' ? (
        <Tile tile={body.tile} colors={body.colors} measuring={measuring} name={title} />
      ) : body.type === 'table' ? (
        <table>
          <thead>
            <tr>
              {COLUMNS.map((name) => (
                <th key={name} scope="col">
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.rows.slice(from, to).map((cells, i) => (
              <tr key={i} data-row>
                {cells.map((cell, j) => (
                  <td key={j}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <ul>
          {body.rows.slice(from, to).map((row, i) => (
            <li key={i} data-row>
              {body.type === 'steps' && `${String(from + i + 1)}. `}
              {row}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Tile(props: {
  tile: ChartTile;
  colors: ReadonlyMap<string, string>;
  measuring: boolean;
  name: string;
}) {
  const { layout, view, unit } = props.tile;
  const size = { width: view.width * unit, height: view.height * unit };
  if (props.measuring) return <div data-row style={size} />;
  return (
    <svg
      {...size}
      role="img"
      aria-label={`${props.name}の記号図`}
      viewBox={[view.x, view.y, view.width, view.height].join(' ')}
    >
      <ChartDrawing layout={layout} colors={props.colors} unit={unit} text={9.5} view={view} />
    </svg>
  );
}

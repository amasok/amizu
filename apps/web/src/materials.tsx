import type { Work } from '@amizu/contract';
import {
  type Accessory,
  describePlacements,
  type Pattern,
  summarizeMaterials,
} from '@amizu/pattern';
import { Icon } from './icons.tsx';
import { Header, Link, LoadFailed, Loading } from './parts.tsx';
import { loadWorkAndPattern, patternKey } from './pattern-data.ts';
import { hasLooseParts, toolsText, yarnUseText } from './pattern-text.ts';
import { Unreadable } from './pattern-view.tsx';
import { useLoaded } from './use-loaded.ts';

/** @param number 省くと、いちばん新しい版 */
export function MaterialsPage({ id, number }: { id: string; number: number | undefined }) {
  const { result, retry } = useLoaded(loadWorkAndPattern, patternKey(id, number));
  const back =
    number === undefined ? `/works/${id}/pattern` : `/works/${id}/versions/${String(number)}`;
  if (result.state !== 'ready') {
    return (
      <>
        <Header title="材料" back={back} />
        <main>
          {result.state === 'loading' ? (
            <Loading />
          ) : (
            <LoadFailed message={result.message} retry={retry} />
          )}
        </main>
      </>
    );
  }
  const { work, loaded } = result.value;
  const note = loaded ? `${work.name}、版 ${String(loaded.version.number)}` : work.name;
  return (
    <>
      <Header title="材料" note={note} back={back}>
        {loaded?.pattern && (
          <Link to={back.replace(/\/pattern$/, '') + '/print'} className="icon-button" label="印刷">
            <Icon name="print" />
          </Link>
        )}
      </Header>
      <main className="materials">
        {!loaded ? (
          <p>まだ編み図がありません。</p>
        ) : loaded.pattern ? (
          <Materials work={work} pattern={loaded.pattern} />
        ) : (
          <Unreadable />
        )}
      </main>
    </>
  );
}

function Materials({ work, pattern }: { work: Work; pattern: Pattern }) {
  const materials = summarizeMaterials(pattern);
  const yarns = new Map(materials.yarns.map((yarn) => [yarn.id, yarn]));
  const counts = new Map(materials.accessories.map(({ id, count }) => [id, count]));
  const { accessories, parts } = pattern;
  return (
    <>
      <h2>糸</h2>
      <table>
        <Head count="目数" />
        <tbody>
          {pattern.yarns.map(({ id, name, color }) => {
            const { stitches = 0, uses = [] } = yarns.get(id) ?? {};
            return (
              <tr key={id}>
                <th scope="row">
                  <div className="item">
                    <svg className="swatch" aria-hidden="true" viewBox="0 0 26 26">
                      <circle cx={13} cy={13} r={12.5} fill={color} />
                    </svg>
                    <strong>{name}</strong>
                  </div>
                </th>
                <td>{stitches.toLocaleString('ja-JP')} 目</td>
                <td>{uses.map((use) => yarnUseText(use, parts)).join('、') || 'なし'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {accessories.length > 0 && (
        <>
          <h2>付属品</h2>
          <table>
            <Head count="数" />
            <tbody>
              {accessories.map((accessory) => (
                <AccessoryRow
                  key={accessory.id}
                  accessory={accessory}
                  count={counts.get(accessory.id) ?? 0}
                  places={describePlacements(pattern, accessory.placements)}
                />
              ))}
            </tbody>
          </table>
        </>
      )}
      {accessories.some(({ url }) => url !== null) && (
        <small>
          商品の候補はエージェントが探したものです。値段と在庫はリンク先で確かめてください。
        </small>
      )}
      <h2>道具など</h2>
      <p className="tools">{toolsText(work.hookSize, parts)}</p>
      {hasLooseParts(accessories) && (
        <div className="caution">
          <Icon name="warning" />
          <p>
            <strong>小さな子が使うとき</strong>
            さし目やリングなどは外れると危ないので、刺しゅうに替えられます。
          </p>
        </div>
      )}
    </>
  );
}

const Head = ({ count }: { count: string }) => (
  <thead>
    <tr>
      <th scope="col">品名</th>
      <th scope="col">{count}</th>
      <th scope="col">使う所</th>
    </tr>
  </thead>
);

function AccessoryRow(props: { accessory: Accessory; count: number; places: string[] }) {
  const { kind, name, sizeMm, color, note, url } = props.accessory;
  return (
    <tr>
      <th scope="row">
        <div className="item">
          <Shape kind={kind} color={color ?? '#8d93a3'} />
          <div>
            <strong>
              {name}
              {sizeMm !== null && ` ${String(sizeMm)} mm`}
            </strong>
            {note && <small>{note}</small>}
            {url !== null && (
              // 行き先は、エージェントが書いた外のサイト。開く前にホスト名が分かるようにする
              <a href={url} target="_blank" rel="noopener noreferrer">
                <Icon name="link" size={16} />
                <span>商品の候補（{new URL(url).host}）</span>
              </a>
            )}
          </div>
        </div>
      </th>
      <td>
        {props.count.toLocaleString('ja-JP')} {kind === 'embroidery' ? 'か所' : '個'}
      </td>
      <td>
        {props.places.map((place, i) => (
          <div key={i}>{place}</div>
        ))}
      </td>
    </tr>
  );
}

const Shape = ({ kind, color }: { kind: Accessory['kind']; color: string }) => (
  <svg className="swatch" aria-hidden="true" viewBox="0 0 26 26">
    {kind === 'embroidery' || kind === 'nose' ? (
      <ellipse cx={13} cy={13} rx={12.5} ry={8.5} fill={color} />
    ) : kind === 'ring' ? (
      <circle cx={13} cy={13} r={10} fill="none" stroke={color} strokeWidth={5} />
    ) : (
      <circle cx={13} cy={13} r={12.5} fill={color} />
    )}
    {kind === 'safety-eye' && <circle className="shine" cx={9} cy={8} r={3} />}
    {kind === 'button' && (
      <>
        <circle className="shine" cx={9.5} cy={13} r={2} />
        <circle className="shine" cx={16.5} cy={13} r={2} />
      </>
    )}
  </svg>
);

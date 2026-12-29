import type { Work } from '@amizu/contract';
import { useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  askText,
  DIFFERENCES,
  type Fix,
  fixText,
  isEmptyFix,
  NO_FIX,
  targetsOf,
  WHOLE,
} from './fix-text.ts';
import { Icon } from './icons.tsx';
import { Header, LoadFailed, Loading } from './parts.tsx';
import { type LoadedPattern, loadWorkAndPattern, patternKey } from './pattern-data.ts';
import { patternBase } from './pattern-view.tsx';
import { useCopy } from './use-copy.ts';
import { useLoaded } from './use-loaded.ts';

const TITLE = '直してほしい所';
/** ことばで足す欄の長さ */
const WORDS = 500;

/** 写真と違う所を選んで、エージェントに頼む文を作る。通信も保存もしない */
export function FixPage({ id, number }: { id: string; number: number }) {
  const { result, retry } = useLoaded(loadWorkAndPattern, patternKey(id, number));
  if (result.state === 'ready' && result.value.loaded) {
    return <Ready work={result.value.work} loaded={result.value.loaded} />;
  }
  return (
    <>
      <Header title={TITLE} back={`/works/${id}`} />
      <main>
        {result.state === 'failed' ? (
          <LoadFailed message={result.message} retry={retry} />
        ) : (
          <Loading />
        )}
      </main>
    </>
  );
}

function Ready({ work, loaded: { version, pattern } }: { work: Work; loaded: LoadedPattern }) {
  const { number } = version;
  const latest = work.latestVersion?.number ?? number;
  const isOld = number < latest;
  const targets = useMemo(() => (pattern ? targetsOf(pattern) : []), [pattern]);
  /** 「別の直しも足す」で決めた分 */
  const [added, setAdded] = useState<readonly Fix[]>([]);
  const [fix, setFix] = useState(NO_FIX);
  const [words, setWords] = useState('');
  const top = useRef<HTMLDivElement>(null);
  /** 押したボタンが消えるので、選ぶ所の初めへ移す */
  const change = (act: () => void) => {
    flushSync(act);
    top.current?.focus({ preventScroll: true });
    top.current?.scrollIntoView({ block: 'start' });
  };
  const text = askText({
    work: work.name,
    number,
    isOld,
    hasPhotos: work.photos.length > 0,
    fixes: [...added, fix],
    targets,
    words,
  });
  return (
    <>
      <Header
        title={TITLE}
        note={`${work.name}・版 ${String(number)}`}
        back={`${patternBase(work.id, number, latest)}/compare`}
      />
      <main>
        {isOld && (
          <p className="old-version">
            前の版 {number} をもとに直すように頼みます。いまの版は {latest} です。
          </p>
        )}
        {work.status === 'confirmed' && (
          <p className="old-version">直すと新しい版ができて、作品は「確認中」に戻ります。</p>
        )}
        <div ref={top} tabIndex={-1} role="group" aria-label={TITLE} className="fix">
          {added.length > 0 && (
            <ul className="fix-added" aria-label="足した直し">
              {added.map((one, index) => {
                const about = fixText(one, targets);
                return (
                  <li key={index}>
                    <span>{about}</span>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`外す: ${about}`}
                      onClick={() => {
                        change(() => {
                          setAdded(added.filter((_, at) => at !== index));
                        });
                      }}
                    >
                      <Icon name="close" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {pattern ? (
            <Choices
              legend="どの部品"
              options={[WHOLE, ...targets].map(({ key, name, id }) => ({ key, label: name, id }))}
              chosen={fix.targets}
              onChange={(targets) => {
                setFix({ ...fix, targets });
              }}
            />
          ) : (
            <p>この版の編み図を表示できないので、部品は選べません。違う所だけで頼めます。</p>
          )}
          <Choices
            legend="どう違う"
            options={DIFFERENCES.map(({ id, label }) => ({ key: id, label, id: null }))}
            chosen={fix.differences}
            onChange={(differences) => {
              setFix({ ...fix, differences });
            }}
          />
          {!isEmptyFix(fix) && (
            <button
              type="button"
              className="button secondary"
              onClick={() => {
                change(() => {
                  setAdded([...added, fix]);
                  setFix(NO_FIX);
                });
              }}
            >
              <Icon name="plus" />
              別の直しも足す
            </button>
          )}
        </div>
        <label className="field">
          ことばで足す（なくてもよい）
          <textarea
            rows={3}
            value={words}
            maxLength={WORDS}
            autoComplete="off"
            aria-describedby="words-example"
            onChange={(event) => {
              setWords(event.target.value);
            }}
          />
        </label>
        <small id="words-example">例: 写真のほうが、耳が少し外側に開いている。</small>
        <Ask text={text} />
      </main>
    </>
  );
}

/** いくつでも選べる札。選んだことは、色とチェックの印で見せる */
function Choices<K extends string>(props: {
  legend: string;
  options: readonly { key: K; label: string; id: string | null }[];
  chosen: ReadonlySet<K>;
  onChange: (chosen: ReadonlySet<K>) => void;
}) {
  const { chosen, onChange } = props;
  return (
    <fieldset>
      <legend>{props.legend}</legend>
      <div className="choices">
        {props.options.map(({ key, label, id }) => (
          <label key={key}>
            <input
              type="checkbox"
              autoComplete="off"
              checked={chosen.has(key)}
              onChange={({ target }) => {
                const next = new Set(chosen);
                if (target.checked) next.add(key);
                else next.delete(key);
                onChange(next);
              }}
            />
            <span>
              {label}
              {id !== null && <small>{id}</small>}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Ask({ text }: { text: string }) {
  const { message, copy } = useCopy();
  /** 写した文。選び直した後に「コピーしました」を残さない */
  const [copied, setCopied] = useState('');
  return (
    <section className="band">
      <h2>エージェントに頼む文</h2>
      <p className="quote">{text}</p>
      <button
        type="button"
        className="button"
        onClick={() => {
          setCopied(text);
          void copy(text);
        }}
      >
        <Icon name="copy" />
        頼む文をコピー
      </button>
      <small role="status">
        {(copied === text && message) ||
          'エージェントのチャットに貼ると、直した新しい版を書きに来ます。'}
      </small>
    </section>
  );
}

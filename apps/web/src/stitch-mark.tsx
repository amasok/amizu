import { type Mark, STITCH_NAMES } from '@amizu/pattern';

/** 日本の編み図の記号 */
const PATHS: Record<Mark, string> = {
  ch: 'M3 12a9 4.5 0 1018 0 9 4.5 0 10-18 0',
  sl: 'M9 12a3 3 0 106 0 3 3 0 10-6 0',
  sc: 'M5 5l14 14M19 5L5 19',
  hdc: 'M12 4v17M6 4h12',
  dc: 'M12 4v17M6 4h12M8 14l8-4',
  tr: 'M12 3v18M6 3h12M8 12l8-4M8 17l8-4',
  popcorn: 'M12 3c-8 5-8 13 0 18M12 3c8 5 8 13 0 18M12 3v18',
  inc: 'M4 5l8 14 8-14',
  dec: 'M4 19l8-14 8 14',
};

/** `label` を付けないと、隣の文字に任せて読み上げない */
export const StitchMark = ({ mark, label = false }: { mark: Mark; label?: boolean }) => (
  <svg
    className="mark"
    {...(label ? { role: 'img', 'aria-label': STITCH_NAMES[mark] } : { 'aria-hidden': true })}
    width={18}
    height={18}
    viewBox="0 0 24 24"
  >
    <path className={mark === 'sl' ? 'dot' : undefined} d={PATHS[mark]} />
  </svg>
);

export const Legend = ({ marks }: { marks: readonly Mark[] }) => (
  <ul className="legend" aria-label="記号">
    {marks.map((mark) => (
      <li key={mark}>
        <StitchMark mark={mark} />
        {STITCH_NAMES[mark]}
      </li>
    ))}
  </ul>
);

import { LIMITS, type Size, type SourceKind, type Yarn } from '@amizu/contract';
import { EMPTY_YARN, type FormValues, hintKeysOf } from './form-values.ts';
import { Icon } from './icons.tsx';

interface FieldProps<T> {
  value: T;
  onChange: (value: T) => void;
}

export const TextField = (
  props: FieldProps<string> & { label: string; maxLength: number; describedBy?: string },
) => (
  <label className="field">
    {props.label}
    <input
      type="text"
      autoComplete="off"
      value={props.value}
      maxLength={props.maxLength}
      aria-describedby={props.describedBy}
      onChange={(event) => {
        props.onChange(event.target.value);
      }}
    />
  </label>
);

/** 長さ (mm) の欄。全角の数字も打てるように、type="number" にしない */
export const NumberField = (
  props: FieldProps<string> & { label: string; describedBy?: string },
) => (
  <label className="field">
    {props.label}
    <span className="with-unit">
      <input
        type="text"
        inputMode="decimal"
        autoComplete="off"
        value={props.value}
        maxLength={10}
        aria-describedby={props.describedBy}
        onChange={(event) => {
          props.onChange(event.target.value);
        }}
      />
      <span aria-hidden="true">mm</span>
    </span>
  </label>
);

const SIZE_LABELS: Record<keyof Size, string> = {
  heightMm: '高さ',
  widthMm: '幅',
  depthMm: '奥行き',
};

export const SizeFields = ({ value, onChange }: FieldProps<FormValues['size']>) => (
  <fieldset>
    <legend>もとの大きさ</legend>
    <div className="columns">
      {(Object.keys(SIZE_LABELS) as (keyof Size)[]).map((key) => (
        <NumberField
          key={key}
          label={SIZE_LABELS[key]}
          value={value[key]}
          onChange={(text) => {
            onChange({ ...value, [key]: text });
          }}
        />
      ))}
    </div>
  </fieldset>
);

/**
 * 編み図の精度に効く 3 つ (高さ、糸の太さと針、編み方)。写真のすぐ後に出す。
 * 高さと 1 本目の糸の太さは、「くわしく」と同じ値を見せる
 */
export function HintFields(props: {
  values: FormValues;
  set: <K extends keyof FormValues>(key: K) => (value: FormValues[K]) => void;
}) {
  const { values, set } = props;
  const { size, yarns } = hintKeysOf(values.sourceKind);
  const [first = EMPTY_YARN, ...rest] = values[yarns];
  return (
    <fieldset aria-describedby="hints-about">
      <legend>編み図の手がかり（わかる範囲で）</legend>
      <small id="hints-about">
        空のままでも大丈夫です。そのときは、エージェントが写真から大きさの見当をつけます。
      </small>
      <div className="columns">
        <NumberField
          label={HEIGHT_LABELS[values.sourceKind]}
          value={values[size].heightMm}
          describedBy="hints-example"
          onChange={(heightMm) => {
            set(size)({ ...values[size], heightMm });
          }}
        />
        <TextField
          label={rest.length > 0 ? '糸 1 の太さ' : '糸の太さ'}
          value={first.weight}
          maxLength={LIMITS.yarnWeight}
          describedBy="hints-example"
          onChange={(weight) => {
            set(yarns)([{ ...first, weight }, ...rest]);
          }}
        />
        <TextField
          label="かぎ針"
          value={values.hookSize}
          maxLength={LIMITS.hookSize}
          describedBy="hints-example"
          onChange={set('hookSize')}
        />
      </div>
      <small id="hints-example">例: 12 cm なら「120」、糸は「合太」、針は「4/0 号」</small>
      <label className="field">
        メモ（編み方でわかっていること）
        <textarea
          rows={3}
          value={values.memo}
          maxLength={LIMITS.memo}
          aria-describedby="memo-example"
          onChange={(event) => {
            set('memo')(event.target.value);
          }}
        />
      </label>
      <small id="memo-example">
        例: 上から編む。足は裾に続けて編む。耳は別に編んで縫い付ける。
      </small>
    </fieldset>
  );
}

const HEIGHT_LABELS: Record<SourceKind, string> = {
  crochet: '高さ',
  mascot: '目標の高さ',
  other: 'もとの高さ',
};

export function YarnFields({ legend, value, onChange }: FieldProps<Yarn[]> & { legend: string }) {
  const change = (index: number, key: keyof Yarn) => (text: string) => {
    onChange(value.map((yarn, at) => (at === index ? { ...yarn, [key]: text } : yarn)));
  };
  return (
    <fieldset>
      <legend>{legend}</legend>
      {value.map((yarn, index) => (
        <div
          key={index}
          className="yarn"
          role="group"
          aria-label={`${legend} ${String(index + 1)}`}
        >
          <TextField
            label="糸の名前"
            value={yarn.name}
            maxLength={LIMITS.yarnName}
            onChange={change(index, 'name')}
          />
          <div className="columns">
            <TextField
              label="色"
              value={yarn.color}
              maxLength={LIMITS.yarnColor}
              onChange={change(index, 'color')}
            />
            <TextField
              label="太さ"
              value={yarn.weight}
              maxLength={LIMITS.yarnWeight}
              onChange={change(index, 'weight')}
            />
          </div>
          {value.length > 1 && (
            <button
              type="button"
              className="button secondary"
              onClick={() => {
                onChange(value.filter((_, at) => at !== index));
              }}
            >
              この糸を外す
            </button>
          )}
        </div>
      ))}
      {value.length < LIMITS.yarns && (
        <button
          type="button"
          className="button secondary"
          onClick={() => {
            onChange([...value, EMPTY_YARN]);
          }}
        >
          <Icon name="plus" />
          糸を足す
        </button>
      )}
    </fieldset>
  );
}

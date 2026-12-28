import { LIMITS, type Size, type Yarn } from '@amizu/contract';
import { EMPTY_YARN, type FormValues } from './form-values.ts';
import { Icon } from './icons.tsx';

interface FieldProps<T> {
  value: T;
  onChange: (value: T) => void;
}

export const TextField = (props: FieldProps<string> & { label: string; maxLength: number }) => (
  <label className="field">
    {props.label}
    <input
      type="text"
      autoComplete="off"
      value={props.value}
      maxLength={props.maxLength}
      onChange={(event) => {
        props.onChange(event.target.value);
      }}
    />
  </label>
);

/** 長さ (mm) の欄。全角の数字も打てるように、type="number" にしない */
export const NumberField = (props: FieldProps<string> & { label: string }) => (
  <label className="field">
    {props.label}
    <span className="with-unit">
      <input
        type="text"
        inputMode="decimal"
        autoComplete="off"
        value={props.value}
        maxLength={10}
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

import type { SourceKind, Work, WorkFields } from '@amizu/contract';
import { LIMITS } from '@amizu/contract';
import { type SubmitEvent, useState } from 'react';
import { createWork, getWork, messageOf, updateWork } from './api.ts';
import { NumberField, SizeFields, TextField, YarnFields } from './fields.tsx';
import { EMPTY_FORM, FormError, type FormValues, toFields, toForm } from './form-values.ts';
import { SOURCE_KINDS } from './labels.ts';
import { Header, LoadFailed, Loading } from './parts.tsx';
import { goBack, goTo } from './path.ts';
import { useLoaded } from './use-loaded.ts';
import { useMounted } from './use-mounted.ts';

export function NewWork() {
  // 送り直しても、同じ作品として登録する
  const [id] = useState(() => crypto.randomUUID());
  return (
    <>
      <Header title="作品を登録" back="/" />
      <WorkForm
        initial={EMPTY_FORM}
        submitLabel="登録する"
        save={(fields) => createWork({ ...fields, id })}
        onSaved={() => {
          goTo(`/works/${id}`, { replace: true });
        }}
      />
    </>
  );
}

export function EditWork({ id }: { id: string }) {
  const { result, retry } = useLoaded(getWork, id);
  const detail = `/works/${id}`;
  return (
    <>
      <Header title="作品を編集" back={detail} />
      {result.state === 'ready' ? (
        <EditForm work={result.value} detail={detail} />
      ) : (
        <main>
          {result.state === 'loading' ? (
            <Loading />
          ) : (
            <LoadFailed message={result.message} retry={retry} />
          )}
        </main>
      )}
    </>
  );
}

const EditForm = ({ work, detail }: { work: Work; detail: string }) => (
  <WorkForm
    initial={toForm(work)}
    openDetails
    submitLabel="保存する"
    save={(fields) => updateWork(work.id, { ...fields, version: work.version })}
    onSaved={() => {
      goBack(detail);
    }}
  />
);

function WorkForm(props: {
  initial: FormValues;
  openDetails?: boolean;
  submitLabel: string;
  save: (fields: WorkFields) => Promise<Work>;
  onSaved: () => void;
}) {
  const [values, setValues] = useState(props.initial);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const isMounted = useMounted();
  /** 1 つの欄を書き換える関数 */
  const set =
    <K extends keyof FormValues>(key: K) =>
    (value: FormValues[K]) => {
      setValues((before) => ({ ...before, [key]: value }));
    };

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      await props.save(toFields(values));
      // 待つ間に戻っていたら、いま見ている画面を動かさない
      if (isMounted()) props.onSaved();
    } catch (error) {
      setMessage(error instanceof FormError ? error.message : messageOf(error));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} noValidate>
      <main>
        <TextField
          label="名前"
          value={values.name}
          maxLength={LIMITS.name}
          onChange={set('name')}
        />
        <details open={props.openDetails}>
          <summary>くわしく</summary>
          <fieldset>
            <legend>元にするもの</legend>
            <div className="row">
              {(Object.keys(SOURCE_KINDS) as SourceKind[]).map((kind) => (
                <label key={kind} className="choice">
                  <input
                    type="radio"
                    name="source-kind"
                    checked={values.sourceKind === kind}
                    onChange={() => {
                      set('sourceKind')(kind);
                    }}
                  />
                  {SOURCE_KINDS[kind]}
                </label>
              ))}
            </div>
          </fieldset>
          <SizeFields legend="実寸 (mm)" value={values.size} onChange={set('size')} />
          <YarnFields legend="糸" value={values.yarns} onChange={set('yarns')} />
          <TextField
            label="かぎ針の号数"
            value={values.hookSize}
            maxLength={LIMITS.hookSize}
            onChange={set('hookSize')}
          />
          <fieldset>
            <legend>ゲージ (mm)</legend>
            <div className="columns">
              <NumberField label="1 目の幅" value={values.stitchMm} onChange={set('stitchMm')} />
              <NumberField label="1 段の高さ" value={values.roundMm} onChange={set('roundMm')} />
            </div>
          </fieldset>
          {values.sourceKind === 'mascot' && (
            <>
              <SizeFields
                legend="目標の寸法 (mm)"
                value={values.targetSize}
                onChange={set('targetSize')}
              />
              <YarnFields
                legend="使いたい糸"
                value={values.targetYarns}
                onChange={set('targetYarns')}
              />
            </>
          )}
          <label className="field">
            メモ
            <textarea
              rows={4}
              value={values.memo}
              maxLength={LIMITS.memo}
              onChange={(event) => {
                set('memo')(event.target.value);
              }}
            />
          </label>
        </details>
      </main>
      <div className="actions">
        {message && (
          <p className="error" role="alert">
            {message}
          </p>
        )}
        <button type="submit" className="primary" disabled={busy}>
          {busy ? '保存しています…' : props.submitLabel}
        </button>
      </div>
    </form>
  );
}

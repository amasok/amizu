import { type ReactNode, useEffect, useRef } from 'react';

/** 画面の下から出す窓。`onClose` で外から外す。Esc と、外側を押しても閉じる */
export function Sheet(props: {
  label: string;
  /** 処理の結果を待つ間は、閉じさせない */
  busy: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => {
      element?.close();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className="sheet"
      aria-label={props.label}
      onCancel={(event) => {
        event.preventDefault();
        if (!props.busy) props.onClose();
      }}
      onClick={(event) => {
        if (!props.busy && event.target === event.currentTarget) props.onClose();
      }}
    >
      <div>{props.children}</div>
    </dialog>
  );
}

import { useState } from 'react';

/** 文字をクリップボードに写す。`message` は、できたかを知らせる文 */
export function useCopy() {
  const [message, setMessage] = useState('');
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setMessage('コピーしました。');
    } catch {
      setMessage('コピーできませんでした。上の文を選んでコピーしてください。');
    }
  };
  return { message, copy };
}

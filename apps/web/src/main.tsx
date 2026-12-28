import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app.tsx';
import { keepScreens, resetScreens, startLatest } from './offline/version.ts';
import './styles.css';

// ログアウトの後に「戻る」で、ブラウザが覚えている前の人の画面を出さない
window.addEventListener('pageshow', (event) => {
  if (event.persisted) window.location.reload();
});

async function start() {
  if (new URLSearchParams(window.location.search).has('reset')) {
    await resetScreens();
    window.location.replace('/');
    return;
  }
  if (import.meta.env.PROD && (await startLatest())) {
    window.location.reload();
    return;
  }
  const root = document.getElementById('root');
  if (!root) throw new Error('root がない');
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  if (import.meta.env.PROD) void keepScreens();
}
void start();

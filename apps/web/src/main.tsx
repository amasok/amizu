import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app.tsx';
import './styles.css';

// ログアウトの後に「戻る」で、ブラウザが覚えている前の人の画面を出さない
window.addEventListener('pageshow', (event) => {
  if (event.persisted) window.location.reload();
});

const root = document.getElementById('root');
if (!root) throw new Error('root がない');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

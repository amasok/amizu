import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** 画面の部品の一覧と版を、Service Worker (sw/sw.ts) に書き込む */
function screens(): Plugin {
  return {
    name: 'amizu-screens',
    apply: 'build',
    enforce: 'post',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const contents = new Map<string, string | Uint8Array>();
        for (const file of Object.values(bundle)) {
          if (file.fileName === 'sw.js') continue;
          const path = file.fileName === 'index.html' ? '/' : `/${file.fileName}`;
          contents.set(path, file.type === 'chunk' ? file.code : file.source);
        }
        for (const name of readdirSync(at('public'))) {
          // 配り方の設定で、配られるファイルではない
          if (name !== '_headers') contents.set(`/${name}`, readFileSync(at(`public/${name}`)));
        }
        const worker = bundle['sw.js'];
        const entry = Object.values(bundle).find(
          (file) => file.type === 'chunk' && file.isEntry && file.fileName !== 'sw.js',
        );
        if (worker?.type !== 'chunk' || !entry || !contents.has('/')) {
          throw new Error('画面の部品がそろわない');
        }
        if (worker.imports.length > 0) throw new Error('sw.ts は、1 つのファイルにする');
        const files = [...contents.keys()].toSorted();
        const hash = createHash('sha256').update(worker.code);
        for (const path of files) hash.update(`\0${path}\0`).update(contents.get(path) ?? '');
        // ヘッダも控えに残るので、変わったら版を替える
        hash.update(readFileSync(at('public/_headers')));
        const version = hash.digest('hex').slice(0, 16);
        const value = JSON.stringify({ version, files, entry: `/${entry.fileName}` });
        if (!worker.code.includes('__SCREENS__')) throw new Error('sw.ts に一覧を書き込めない');
        worker.code = worker.code.replace('__SCREENS__', () => value);
      },
    },
  };
}

export default defineConfig({
  server: {
    proxy: { '/api': 'http://localhost:8787' },
  },
  plugins: [react(), screens()],
  build: {
    rolldownOptions: {
      input: { index: at('index.html'), sw: at('sw/sw.ts') },
      output: {
        entryFileNames: ({ name }) => (name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js'),
      },
    },
  },
});

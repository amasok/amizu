import type { photoStore } from '../photos/store.ts';
import type { workStore } from '../works/store.ts';

/** ログインを確かめた後の経路で使えるもの。どちらも、その人から見た範囲だけを扱う */
export interface SignedInEnv {
  Bindings: Env;
  Variables: { works: ReturnType<typeof workStore>; photos: ReturnType<typeof photoStore> };
}

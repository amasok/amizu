import type { ActiveSession } from '../auth/sessions.ts';
import type { patternStore } from '../patterns/store.ts';
import type { photoStore } from '../photos/store.ts';
import type { workStore } from '../works/store.ts';

/** ログインを確かめた後の経路で使えるもの。作品と写真は、その人から見た範囲だけを扱う */
export interface SignedInEnv {
  Bindings: Env;
  Variables: {
    session: ActiveSession;
    works: ReturnType<typeof workStore>;
    photos: ReturnType<typeof photoStore>;
    patterns: ReturnType<typeof patternStore>;
  };
}

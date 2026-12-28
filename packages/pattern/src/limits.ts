export const PATTERN_LIMITS = {
  /**
   * JSON にしたときの UTF-8 のバイト数。
   * 確かめる時間を、Workers の Free プランの CPU 時間 (1 回 10 ms) に収めるため。6 部品のくまで 4 KB ほど
   */
  bytes: 64 * 1024,
  parts: 40,
  accessories: 40,
  yarns: 20,
  /** 1 部品の段 */
  rounds: 200,
  /** 1 段にできる目。作り目の鎖と、`n`・`skip`・`repeat` の上限も同じ */
  stitches: 400,
  /** 1 つの `ops` に並べられる要素 */
  ops: 400,
  /** `repeat` の入れ子 */
  repeatDepth: 3,
  /** `same` に並べられる要素 */
  same: 20,
  /** 1 目にまとめられる目 */
  together: 20,
  /** 部品・付属品 1 つに書ける `placements` */
  placements: 40,
  /** 部品・付属品 1 つの個数 (付ける相手の個数を掛けた後) */
  pieces: 1_000,
  /** 1 段に文を付ける色替え。1 目ごとに替える段で、文が膨らまないようにするため */
  yarnChanges: 4,
  /** 一度に返すエラー */
  issues: 50,
  id: 32,
  name: 60,
  note: 200,
  url: 2_000,
  gauge: { min: 0.1, max: 200 },
  sizeMm: { min: 0.1, max: 1_000 },
} as const;

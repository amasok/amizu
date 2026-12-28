import { photoIdSchema, saveVersionSchema, type Status, VERSION_LIMITS } from '@amizu/contract';
import {
  generateRounds,
  parsePattern,
  type Pattern,
  PATTERN_LIMITS,
  stitchCounts,
} from '@amizu/pattern';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { patternStore } from '../patterns/store.ts';
import { applyChanges, type Change, changeSchema, MAX_CHANGES } from './changes.ts';
import { EXAMPLE, PATTERN_GUIDE } from './guide.ts';
import { failed, json, NOT_FOUND, problem, safely, STRICT } from './results.ts';
import { changedParts, movedPlacements, summarize } from './summary.ts';

/**
 * エージェントが書ける編み図の大きさ (バイト)。保存できる上限より小さくする。
 * 確かめる時間と形を計算する時間を合わせて、CPU 時間 (1 回 10 ms) に収めるため
 */
export const EDIT_BYTES = 24 * 1024;
/** JSON がこの文字数より長い編み図は、部品を指定しなければ、段を省いて返す */
export const FULL_LENGTH = 12 * 1024;

type Patterns = ReturnType<typeof patternStore>;

const workId = photoIdSchema.describe('作品の ID');
const length = z.number().positive().max(PATTERN_LIMITS.sizeMm.max);
const gaugeLength = z.number().min(PATTERN_LIMITS.gauge.min).max(PATTERN_LIMITS.gauge.max);

// 要求のたびに作り直さないように、形は 1 回だけ作る
const GET_INPUT = z.strictObject(
  {
    workId,
    version: z.int().min(1).max(VERSION_LIMITS.perWork).optional().describe('省くと、いまの版'),
    part: z.string().max(PATTERN_LIMITS.id).optional().describe('部品の ID。この部品だけを返す'),
  },
  STRICT,
);
const GENERATE_INPUT = z.strictObject(
  {
    shape: z
      .enum(['sphere', 'ellipsoid', 'cylinder', 'cone', 'disc'])
      .describe(
        'sphere: 球、ellipsoid: 縦だけを伸び縮みさせた球、cylinder: 底が平らで上が開いた筒、cone: 先から編んで広い側が開いた円すい、disc: 平らな円',
      ),
    diameter: length.describe('いちばん太い所の直径 (mm)'),
    height: length.optional().describe('高さ (mm)。sphere と disc では書かない'),
    gauge: z
      .strictObject({ stitchMm: gaugeLength, roundMm: gaugeLength }, STRICT)
      .describe('1 目の幅と 1 段の高さ (mm)。編み図の gauge と同じにする'),
    yarn: z.string().max(PATTERN_LIMITS.id).default('A').describe('段に使う糸の ID'),
    stuffing: z
      .enum(['firm', 'light', 'none'])
      .optional()
      .describe('綿の量。省くと disc は none、ほかは firm'),
  },
  STRICT,
);
const EDIT_INPUT = z.strictObject(
  {
    workId,
    base: saveVersionSchema.shape.base.describe(
      '元にした版の番号。get_pattern の latest。編み図がまだなければ 0',
    ),
    reason: saveVersionSchema.shape.reason.describe(
      `変更理由。利用者が版の一覧で読む 1 行。${String(VERSION_LIMITS.reason)} 文字まで`,
    ),
    dryRun: z
      .boolean()
      .default(false)
      .describe('true なら保存せずに、目数・寸法・エラーだけを返す'),
    changes: z.array(changeSchema).min(1).max(MAX_CHANGES),
  },
  STRICT,
);
const STATUS_INPUT = z.strictObject({ workId, status: z.literal('reviewing') }, STRICT);

/** 見るだけのツール。`generate_rounds` は計算だけで、何も保存しない */
export function registerPatternReaders(server: McpServer, patterns: Patterns): void {
  const annotations = { readOnlyHint: true, openWorldHint: false };

  server.registerTool(
    'get_pattern',
    {
      title: '編み図',
      description: `編み図 (pattern) と、計算した個数・目数・寸法 (calculated)、版の番号と変更理由、いまの版の番号 (latest)、作品の状態を返す。
calculated.parts の stitches は、1 段目から順の目数。size は 1 個分の mm で、作品全体の size は付属品を除く。
大きい編み図では pattern の段を省くので、部品ごとに part を指定して読む。直すときは、latest を edit_pattern の base にする。`,
      inputSchema: GET_INPUT,
      annotations,
    },
    ({ workId, version, part }) =>
      safely(async () => {
        const found = await patterns.find(workId, version);
        if (!found.ok) return NOT_FOUND;
        const { status, latest, saved } = found.value;
        if (latest === 0) return NO_PATTERN;
        if (!saved) return problem(`版は 1〜${String(latest)} です。`);
        const pattern = readSaved(saved.pattern);
        const head = { status, latest, version: saved.version };
        if (part === undefined) {
          const large = saved.pattern.length > FULL_LENGTH;
          return json({
            ...head,
            ...(large && { note: '大きいので段を省きました。part を指定すると読めます' }),
            pattern: large ? withoutRounds(pattern) : pattern,
            calculated: summarize(pattern),
          });
        }
        const one = pattern.parts.find(({ id }) => id === part);
        if (!one) {
          const known = pattern.parts.map(({ id }) => id).join(' / ');
          return problem(`その部品はありません。あるのは ${known} です。`);
        }
        const { parts } = summarize(pattern, new Set([one.id]));
        return json({ ...head, part: one, calculated: parts.find(({ id }) => id === one.id) });
      }),
  );

  server.registerTool(
    'generate_rounds',
    {
      title: '標準の段',
      description: `形と寸法とゲージから、標準の段を計算して返す。保存はしない。
part (start・mode・stuffing・rounds) に id と name を足すと、edit_pattern の部品として使える。
目数は整数なので、頼んだ寸法とちょうど同じにはならない。size (できる寸法) と difference (できる寸法 - 頼んだ寸法、mm) を必ず見て、大きく違うなら寸法を少し変えて作り直す。
球は、最後に残った目を糸で絞って閉じる。綿で膨らむ分は計算に入っている。`,
      inputSchema: GENERATE_INPUT,
      annotations,
    },
    ({ height, stuffing, ...input }) =>
      safely(() => {
        // height がいる形で省かれていれば、generateRounds が直す欄を付けて断る
        const made = generateRounds({
          ...input,
          ...(height !== undefined && { height }),
          ...(stuffing && { stuffing }),
        } as Parameters<typeof generateRounds>[0]);
        if (!made.ok)
          return Promise.resolve(failed({ error: 'invalid_input', issues: made.issues }));
        const { part, size, difference } = made;
        return Promise.resolve(
          json({
            part,
            stitches: stitchCounts(part),
            size: tenths(size),
            difference: tenths(difference),
          }),
        );
      }),
  );
}

/** `write` のトークンだけに見せるツール */
export function registerPatternWriters(server: McpServer, patterns: Patterns): void {
  server.registerTool(
    'edit_pattern',
    {
      title: '編み図を書く',
      description: `変更を上から順に当てて、1 つの新しい版として保存する。1 つでも間違いがあれば何も保存しない。
先に dryRun: true で試し、目数と寸法を確かめてから、同じ内容を dryRun: false で送る。
- 初めての版は base: 0 で、changes を [{ "action": "set_pattern", "pattern": {...} }] にする
- 直すときは変える所だけを書く。例: [{ "action": "replace_rounds", "part": "head", "from": 7, "to": 8, "rounds": [{ "yarn": "A", "ops": [{ "st": "sc", "n": 36 }] }] }, { "action": "update_part", "part": "ear", "set": { "stuffing": "light" } }]
- 段の番号は、上の変更を当てた後の番号。1 つの部品の何か所も直すときは、後ろの段から書くとずれない
- 1 回の本文は 32 KB まで。大きい編み図は、部品を add_part で何回かに分けて足す。編み図の全体も ${String(EDIT_BYTES / 1024)} KB まで
- エラーの issues には、部品 (part)・段 (round)・期待 (expected)・実際 (actual) が入る。段の番号は、変更を当てた後の番号

${PATTERN_GUIDE}`,
      inputSchema: EDIT_INPUT,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    (input) => safely(() => editPattern(patterns, input)),
  );

  server.registerTool(
    'set_status',
    {
      title: '作品の状態',
      description:
        '作品を waiting (編み図案待ち) から reviewing (確認中) にする。編み図のない作品では断る。edit_pattern で版を書くと自動で reviewing になるので、ふつうは呼ばなくてよい。確定は人だけができ、確定した作品をこのツールでは戻せない。',
      inputSchema: STATUS_INPUT,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    ({ workId }) =>
      safely(async () => {
        const found = await patterns.find(workId);
        if (!found.ok) return NOT_FOUND;
        const { status, latest } = found.value;
        // 初めての版を書く文の中で「確認中」になる (DB のトリガー)。版のない作品だけが「編み図案待ち」
        if (latest === 0) return NO_PATTERN;
        if (status === 'confirmed') {
          return problem('確定した作品です。直すときは、edit_pattern で新しい版を書いてください。');
        }
        return json({ status });
      }),
  );
}

async function editPattern(
  patterns: Patterns,
  { workId, base, reason, dryRun, changes }: z.output<typeof EDIT_INPUT>,
): Promise<CallToolResult> {
  const found = await patterns.find(workId);
  if (!found.ok) return NOT_FOUND;
  const { latest, saved } = found.value;
  if (latest !== base) return conflict(latest);

  const draft = draftOf(saved && readSaved(saved.pattern), changes);
  if (!draft.ok) return failed(draft.problem);
  const { pattern, calculated, warnings } = draft;
  if (saved && saved.pattern === JSON.stringify(pattern)) {
    return problem('いまの版と同じ内容なので、保存しません。');
  }
  if (dryRun) return json({ saved: false, base, calculated, warnings });

  const result = await patterns.save(workId, { base, reason, pattern });
  if (result.ok) {
    const status: Status = 'reviewing';
    return json({ saved: true, status, version: result.value, calculated, warnings });
  }
  if (result.reason === 'conflict') {
    const now = await patterns.find(workId);
    return now.ok ? conflict(now.value.latest) : NOT_FOUND;
  }
  return problem(REFUSALS[result.reason] ?? '保存できませんでした。');
}

type Draft =
  | {
      ok: true;
      pattern: Pattern;
      calculated: ReturnType<typeof summarize>;
      warnings: string[];
    }
  | { ok: false; problem: Parameters<typeof failed>[0] };

/** 変更を当てて確かめ、目数と寸法を計算する。何も保存しない */
function draftOf(before: Pattern | null, changes: readonly Change[]): Draft {
  const applied = applyChanges(before, changes);
  if (!applied.ok) {
    const message = `changes[${String(applied.change)}]: ${applied.message}`;
    return { ok: false, problem: { error: 'invalid_change', message } };
  }
  const parsed = parsePattern(applied.pattern, { bytes: EDIT_BYTES });
  if (!parsed.ok) {
    const { issues, truncated } = parsed;
    return { ok: false, problem: { error: 'invalid_pattern', issues, truncated } };
  }
  const { pattern } = parsed;
  return {
    ok: true,
    pattern,
    calculated: summarize(pattern, changedParts(before, pattern)),
    warnings: movedPlacements(before, pattern),
  };
}

/**
 * 小さい見本を 1 回計算して、V8 にコードを読み込ませておく。起動した直後の要求は、コードの読み込みだけで
 * 数 ms かかる。起動の時間は、要求の CPU 時間 (1 回 10 ms) とは別に数えられる (1 秒まで)
 */
export function warmUp(): void {
  const { gauge } = EXAMPLE;
  const changes = EDIT_INPUT.shape.changes.parse([
    { action: 'set_pattern', pattern: EXAMPLE },
    { action: 'set_gauge', gauge },
  ]);
  draftOf(null, changes);
  generateRounds({ shape: 'ellipsoid', diameter: 80, height: 100, gauge, yarn: 'A' });
}

const NO_PATTERN = problem(
  'この作品には、まだ編み図がありません。初めての版は、write のトークンの edit_pattern に base: 0 と set_pattern を渡して書きます。',
);
const conflict = (latest: number) =>
  problem(
    `base がいまの版と違います。いまの版は ${String(latest)} です。get_pattern で読み直し、ほかの人の変更を消さないように直してから、base: ${String(latest)} で送ってください。`,
  );
const REFUSALS: Partial<Record<string, string>> = {
  not_found: '見つかりません。ID を確かめてください。',
  invalid_request: 'reason を、目に見える文字のある 1 行で書いてください。',
  too_many_requests: `1 つの作品に書ける版は、1 時間に ${String(VERSION_LIMITS.perHour)} 個までです。dryRun で確かめながら、変更を 1 つの版にまとめて、時間をおいて書いてください。`,
  too_many_versions: `1 つの作品の版は ${String(VERSION_LIMITS.perWork)} 個までです。これ以上は書けません。`,
  pattern_storage_full: '編み図を保存する場所がいっぱいです。利用者に知らせてください。',
  daily_limit:
    'きょう書ける量を使い切りました。日本時間の午前 9 時を過ぎてから、もう一度書いてください。',
};

/** 保存してあるのは `parsePattern` を通った編み図だけなので、確かめ直さない */
const readSaved = (text: string) => JSON.parse(text) as Pattern;

const withoutRounds = (pattern: Pattern) => ({
  ...pattern,
  parts: pattern.parts.map(({ rounds, ...part }) => ({ ...part, roundCount: rounds.length })),
});

const tenths = ({ diameter, height }: { diameter: number; height: number | null }) => ({
  diameter: Math.round(diameter * 10) / 10,
  height: height === null ? null : Math.round(height * 10) / 10,
});

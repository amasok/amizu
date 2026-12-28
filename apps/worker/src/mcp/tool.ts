import type { Scope } from '@amizu/contract';
import type { CallToolResult, McpServer, ToolAnnotations } from '@modelcontextprotocol/server';
import type { z } from 'zod';
import type { Stores } from '../app/signed-in.ts';
import { safely } from './results.ts';

/** 1 回の要求だけで使うもの。人に結びつくので、要求をまたいで持たない */
export interface ToolContext extends Stores {
  version: string;
  /** トークンの許可。`write` でなければ、書くツールは一覧にも出さず、呼んでも「ない」になる */
  scope: Scope;
  /** 写真の URL を作るための鍵と、このサーバーの origin */
  signing: { key: string | undefined; origin: string };
  /** 一覧を読んでよいか。ほかのツールより多くの行を読むので、別に数える */
  canList: () => Promise<boolean>;
  now: () => number;
}

/** ツールの決まった部分。人によらないので、起動のときに 1 回だけ作る */
export interface Tool {
  name: string;
  register: (server: McpServer, context: ToolContext) => void;
  /** 引数が形に合えば動かす。合わなければ、何もせずに null を返す */
  call: (args: unknown, context: ToolContext) => Promise<CallToolResult> | null;
}

interface ToolConfig<S extends z.ZodObject> {
  title: string;
  description: string;
  inputSchema: S;
  annotations: ToolAnnotations;
}

export function defineTool<S extends z.ZodObject>(
  name: string,
  config: ToolConfig<S>,
  handle: (input: z.output<S>, context: ToolContext) => Promise<CallToolResult>,
): Tool {
  const run = (input: z.output<S>, context: ToolContext) => safely(() => handle(input, context));
  return {
    name,
    register: (server, context) => {
      server.registerTool<z.ZodObject, z.ZodObject>(name, config, (input) =>
        run(input as z.output<S>, context),
      );
    },
    call: (args, context) => {
      const input = config.inputSchema.safeParse(args);
      return input.success ? run(input.data, context) : null;
    },
  };
}

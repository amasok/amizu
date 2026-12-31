export { stitchCounts } from './count.ts';
export * from './describe.ts';
export * from './expand.ts';
export * from './generate/rounds.ts';
export type { IssueCode, PatternIssue } from './issues.ts';
export * from './limits.ts';
export * from './materials.ts';
export * from './parse.ts';
export { countPieces, countPlaced, describePlacements } from './placements.ts';
export {
  type Accessory,
  idSchema,
  JOINABLE,
  type Op,
  type Part,
  type Pattern,
  type PatternData,
  patternSchema,
  type Placement,
  type Round,
  STITCHES,
  type StitchKind,
  type StitchOp,
} from './schema.ts';
export * from './shape3d/index.ts';
export * from './picture/index.ts';
export * from './picture/outline.ts';

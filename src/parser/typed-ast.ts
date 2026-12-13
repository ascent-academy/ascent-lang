import type { Span } from '../lexer/token.js';
import type { UnaryOp, BinaryOp, ProgramArg, TypeExpr, Pattern, ImportClause } from './ast.js';
import type { AscentType } from '../types/types.js';

export type TypedLiteral = (
  | { kind: 'literal'; valueType: 'Int'; value: bigint; type: AscentType; span: Span }
  | { kind: 'literal'; valueType: 'Float'; value: number; type: AscentType; span: Span }
  | { kind: 'literal'; valueType: 'Bool'; value: boolean; type: AscentType; span: Span }
  | { kind: 'literal'; valueType: 'String'; value: string; type: AscentType; span: Span }
  | { kind: 'literal'; valueType: 'None'; type: AscentType; span: Span }
  | { kind: 'literal'; valueType: 'Done'; type: AscentType; span: Span }
);

export type TypedTemplatePart = { kind: 'text'; value: string } | { kind: 'hole'; expr: TypedExpr };
export type TypedTemplate = { kind: 'template'; parts: TypedTemplatePart[]; type: AscentType; span: Span };

export type TypedFieldInit = { name: string; declaredType: AscentType; value: TypedExpr };

export type TypedPathStep = (
  | { kind: 'field'; field: string }
  | { kind: 'index'; index: TypedExpr }
);

export type TypedWithUpdate = { path: TypedPathStep[]; declaredType: AscentType; value: TypedExpr };

export type TypedExpr = (
  | TypedLiteral
  | TypedTemplate
  | { kind: 'slot'; name: string; type: AscentType; span: Span }
  | { kind: 'call'; callee: string; module?: string; args: TypedExpr[]; type: AscentType; span: Span }
  | { kind: 'apply'; callee: TypedExpr; args: TypedExpr[]; type: AscentType; span: Span }
  | { kind: 'asyncCall'; callee: string; module?: string; args: TypedExpr[]; type: AscentType; span: Span }
  | { kind: 'await'; task: TypedExpr; type: AscentType; span: Span }
  | { kind: 'methodCall'; receiver: TypedExpr; method: string; args: TypedExpr[]; type: AscentType; span: Span }
  | { kind: 'construct'; typeName: string; fields: TypedFieldInit[]; type: AscentType; span: Span }
  | { kind: 'with'; base: TypedExpr; updates: TypedWithUpdate[]; type: AscentType; span: Span }
  | { kind: 'fieldAccess'; receiver: TypedExpr; field: string; type: AscentType; span: Span }
  | { kind: 'list'; elements: TypedExpr[]; type: AscentType; span: Span }
  | { kind: 'range'; lo: TypedExpr; hi: TypedExpr; type: AscentType; span: Span }
  | { kind: 'index'; list: TypedExpr; index: TypedExpr; type: AscentType; span: Span }
  | { kind: 'unary'; op: UnaryOp; operand: TypedExpr; type: AscentType; span: Span }
  | { kind: 'binary'; op: BinaryOp; left: TypedExpr; right: TypedExpr; type: AscentType; span: Span }
  | { kind: 'coalesce'; left: TypedExpr; right: TypedExpr; type: AscentType; span: Span }
  | TypedFn
  | TypedReturn
  | TypedAbort
  | TypedTry
  | TypedMatch
  | TypedBlock
  | TypedIf
);

export type TypedTryElse = { binding: string | null; body: TypedExpr };

export type TypedTry = {
  kind: 'try';
  subject: TypedExpr;
  elseClause: TypedTryElse | null;
  returnType: AscentType | null;
  propagateType: AscentType;
  type: AscentType;
  span: Span;
};

export type TypedFnParam = { name: string; type: AscentType };

export type TypedFn = {
  kind: 'fn';
  params: TypedFnParam[];
  body: TypedBlock;
  captures: string[];
  async: boolean;
  type: AscentType;
  span: Span;
};

export type TypedReturn = {
  kind: 'return';
  value: TypedExpr | null;
  returnType: AscentType;
  type: AscentType;
  span: Span;
};

export type TypedAbort = {
  kind: 'abort';
  reason: TypedExpr;
  type: AscentType;
  span: Span;
};

export type TypedMatchArm = { pattern: Pattern; body: TypedExpr; span: Span };

export type TypedMatch = {
  kind: 'match';
  subject: TypedExpr;
  arms: TypedMatchArm[];
  type: AscentType;
  span: Span;
};

export type TypedBlock = {
  kind: 'block';
  stmts: TypedStatement[];
  type: AscentType;
  span: Span;
};

export type TypedIf = {
  kind: 'if';
  cond: TypedExpr;
  then: TypedBlock;
  else: TypedBlock | TypedIf | null;
  type: AscentType;
  span: Span;
};

export type TypedFieldDecl = { name: string; type: AscentType };

export type TypedVariantDecl = { tag: string; fields: TypedFieldDecl[] };

export type TypedFieldPattern = { field: string; bind: string; type: AscentType };

export type TypedBindTarget = (
  | { kind: 'name'; name: string }
  | { kind: 'record'; typeName: string; fields: TypedFieldPattern[] }
);

export type TypedStatement = (
  | { kind: 'fix'; target: TypedBindTarget; typeAnnotation: TypeExpr | null; slotType: AscentType; init: TypedExpr; span: Span }
  | { kind: 'mut'; target: TypedBindTarget; typeAnnotation: TypeExpr | null; slotType: AscentType; init: TypedExpr; span: Span }
  | { kind: 'assign'; name: string; slotType: AscentType; value: TypedExpr; span: Span }
  | { kind: 'typeDecl'; name: string; variants: TypedVariantDecl[]; span: Span }
  | { kind: 'expr'; expr: TypedExpr; span: Span }
  | { kind: 'void'; expr: TypedExpr; span: Span }
  | { kind: 'while'; cond: TypedExpr; body: TypedBlock; span: Span }
  | { kind: 'for'; target: TypedBindTarget; elemType: AscentType; iterable: TypedExpr; body: TypedBlock; span: Span }
  | { kind: 'import'; clause: ImportClause; module: string; span: Span }
);

export type TypedProgram = {
  args: ProgramArg[];
  stmts: TypedStatement[];
  bodyStart: number;
};

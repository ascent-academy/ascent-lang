import type { Span } from '../lexer/token.js';

// Int, User
export type TypeName = { kind: 'TypeName'; name: string; span: Span };
// List<T>
export type ListType = { kind: 'ListType'; elem: TypeExpr; span: Span };
// T?
export type OptionalType = { kind: 'OptionalType'; elem: TypeExpr; span: Span };
// T orfail E
export type ResultType = { kind: 'ResultType'; ok: TypeExpr; err: TypeExpr; span: Span };
// Fn(A, B) -> R, async Fn(A) -> R
export type FnType = { kind: 'FnType'; params: TypeExpr[]; result: TypeExpr; async: boolean; span: Span };
// Task<T>
export type TaskType = { kind: 'TaskType'; elem: TypeExpr; span: Span };
// Pair<A, B>
export type PairType = { kind: 'PairType'; first: TypeExpr; second: TypeExpr; span: Span };
// Entry<K, V>
export type EntryType = { kind: 'EntryType'; key: TypeExpr; value: TypeExpr; span: Span };
export type TypeExpr = TypeName | ListType | OptionalType | ResultType | FnType | TaskType | PairType | EntryType;

// 42, 0.5, True, "text", None, Done
export type Literal = (
  | { kind: 'literal'; valueType: 'Int'; value: bigint; span: Span }
  | { kind: 'literal'; valueType: 'Float'; value: number; span: Span }
  | { kind: 'literal'; valueType: 'Bool'; value: boolean; span: Span }
  | { kind: 'literal'; valueType: 'String'; value: string; span: Span }
  | { kind: 'literal'; valueType: 'None'; span: Span }
  | { kind: 'literal'; valueType: 'Done'; span: Span }
);

// "Hi ${name}!", a String with at least one hole
export type TemplatePart = { kind: 'text'; value: string } | { kind: 'hole'; expr: Expr };
export type Template = { kind: 'template'; parts: TemplatePart[]; span: Span };

export type UnaryOp = '-' | 'not';
export type ArithmeticOp = '+' | '-' | '*' | '/' | 'div' | 'mod' | '**';
export type ComparisonOp = '==' | '!=' | '<' | '<=' | '>' | '>=';
export type BooleanOp = 'and' | 'or';
export type BinaryOp = ArithmeticOp | ComparisonOp | BooleanOp;

// { stmt; stmt }
export type Block = { kind: 'block'; stmts: Statement[]; span: Span };

// if (cond) { } else if (cond) { } else { }
export type If = {
  kind: 'if';
  cond: Expr;
  then: Block;
  else: Block | If | null;
  span: Span;
};

// field: value, in a construction
export type FieldInit = { name: string; nameSpan: Span; value: Expr; span: Span };

// .field or [index], in a with update's path
export type PathStep = (
  | { kind: 'field'; field: string; fieldSpan: Span; span: Span }
  | { kind: 'index'; index: Expr; span: Span }
);

// path = value, in a with update
export type WithUpdate = { path: PathStep[]; value: Expr; span: Span };

// 1, -2.5, True, "text"
export type LiteralPattern = (
  | { kind: 'litPattern'; valueType: 'Int'; value: bigint; span: Span }
  | { kind: 'litPattern'; valueType: 'Float'; value: number; span: Span }
  | { kind: 'litPattern'; valueType: 'Bool'; value: boolean; span: Span }
  | { kind: 'litPattern'; valueType: 'String'; value: string; span: Span }
);
// Tag, Tag{ field, field: local }
export type VariantPattern = { kind: 'variantPattern'; tag: string; tagSpan: Span; fields: FieldPattern[]; span: Span };
// value, a lowercase name binding an Optional's present value
export type BindingPattern = { kind: 'bindingPattern'; name: string; nameSpan: Span; span: Span };
// None
export type NonePattern = { kind: 'nonePattern'; span: Span };
// any of the above, or else
export type Pattern = LiteralPattern | VariantPattern | BindingPattern | NonePattern | { kind: 'elsePattern'; span: Span };

// pattern -> body
export type MatchArm = { pattern: Pattern; body: Expr; span: Span };

// match subject { pattern -> body, pattern -> body }
export type Match = { kind: 'match'; subject: Expr; arms: MatchArm[]; span: Span };

// name: Type, in a function's parameters
export type FnParam = { name: string; nameSpan: Span; type: TypeExpr; span: Span };

export type Expr = (
  | Literal
  | Template
  // name
  | { kind: 'slot'; name: string; span: Span }
  // name(args)
  | { kind: 'call'; callee: string; args: Expr[]; span: Span }
  // name!(args)
  | { kind: 'asyncCall'; callee: string; args: Expr[]; span: Span }
  // await task
  | { kind: 'await'; task: Expr; span: Span }
  // callee(args), where callee is no bare name: adder(3)(4), fns[0](x)
  | { kind: 'apply'; callee: Expr; args: Expr[]; span: Span }
  // fn(name: Type): Ret => body, async fn(name: Type): Ret => body
  | { kind: 'fn'; params: FnParam[]; returnType: TypeExpr; body: Block; async: boolean; span: Span }
  // return, return value
  | { kind: 'return'; value: Expr | null; span: Span }
  // abort reason
  | { kind: 'abort'; reason: Expr; span: Span }
  // receiver.method(args)
  | { kind: 'methodCall'; receiver: Expr; method: string; args: Expr[]; span: Span }
  // Name{ field: value }, or a bare Name
  | { kind: 'construct'; typeName: string; typeNameSpan: Span; fields: FieldInit[]; braces: boolean; span: Span }
  // base with path = value, base with { path = value, path = value }
  | { kind: 'with'; base: Expr; updates: WithUpdate[]; braces: boolean; span: Span }
  // receiver.field
  | { kind: 'fieldAccess'; receiver: Expr; field: string; fieldSpan: Span; span: Span }
  // [a, b]
  | { kind: 'list'; elements: Expr[]; span: Span }
  // lo..hi
  | { kind: 'range'; lo: Expr; hi: Expr; span: Span }
  // list[index]
  | { kind: 'index'; list: Expr; index: Expr; span: Span }
  // -x, not x
  | { kind: 'unary'; op: UnaryOp; operand: Expr; span: Span }
  // left + right, and every other BinaryOp
  | { kind: 'binary'; op: BinaryOp; left: Expr; right: Expr; span: Span }
  // opt ?? default
  | { kind: 'coalesce'; left: Expr; right: Expr; span: Span }
  // try subject, try subject else e -> other
  | { kind: 'try'; subject: Expr; elseClause: TryElse | null; span: Span }
  | Match
  | Block
  | If
);

// else e -> other, else -> other, ending a try
export type TryElse = { binding: { name: string; span: Span } | null; body: Expr; span: Span };

// name: Type, in a type declaration
export type FieldDecl = { name: string; nameSpan: Span; type: TypeExpr; span: Span };

// Tag, Tag{ field: Type }, in a type declaration
export type VariantDecl = { tag: string; tagSpan: Span; fields: FieldDecl[]; span: Span };

// field, field: local, in a record or variant pattern
export type FieldPattern = { field: string; fieldSpan: Span; bind: string; bindSpan: Span; span: Span };

// name, Name{ field, field: local }, after fix, mut or for
export type BindTarget = (
  | { kind: 'name'; name: string; nameSpan: Span; span: Span }
  | { kind: 'record'; typeName: string; typeNameSpan: Span; fields: FieldPattern[]; span: Span }
);

export type Statement = (
  // fix target: Type = init
  | { kind: 'fix'; target: BindTarget; typeAnnotation: TypeExpr | null; init: Expr; span: Span }
  // mut target: Type = init
  | { kind: 'mut'; target: BindTarget; typeAnnotation: TypeExpr | null; init: Expr; span: Span }
  // name = value
  | { kind: 'assign'; name: string; nameSpan: Span; value: Expr; span: Span }
  // type Name = { field: Type }, type Name = A{ field: Type } | B
  | { kind: 'typeDecl'; name: string; nameSpan: Span; variants: VariantDecl[]; span: Span }
  // an expression as a statement
  | { kind: 'expr'; expr: Expr; span: Span }
  // void expr
  | { kind: 'void'; expr: Expr; span: Span }
  // while (cond) { }
  | { kind: 'while'; cond: Expr; body: Block; span: Span }
  // for target in iterable { }
  | { kind: 'for'; target: BindTarget; iterable: Expr; body: Block; span: Span }
  // import { a, b } from "mod", import mod from "mod"
  | { kind: 'import'; clause: ImportClause; module: string; moduleSpan: Span; span: Span }
);

// { a, b } or mod, in an import
export type ImportName = { name: string; span: Span };
export type ImportClause = (
  | { kind: 'named'; names: ImportName[] }
  | { kind: 'namespace'; binding: string; bindingSpan: Span }
);

// name: Int, in program (...)
export type ArgType = 'Int' | 'Float' | 'Bool' | 'String';
export type ProgramArg = { name: string; type: ArgType };

// stmt; stmt, or stmt; program (args) { stmt; stmt }
export type Program = { args: ProgramArg[]; stmts: Statement[]; bodyStart: number };

// Public programmatic API for the Ascent language toolchain.
// The `ascent` CLI (see index.ts) is the primary entry point. Embedders
// wanting source-to-typed-AST in one call should use parse():
//
//   const { program, diagnostics } = parse(src, terminalHost.capabilities);
//   if (diagnostics.length > 0) { /* report them; do not execute */ }
//   const inputs = new ProgramInputs(program!.args).set('name', { type: 'String', value: 'Ada' });
//   const result = executeProgram(program!, terminalHost, inputs);
//
// parse()'s capabilities argument is which Host capabilities the program will
// actually run under — required so an import the eventual Host can't satisfy
// (e.g. "fs" with no real filesystem) is rejected at check time (N0018), not
// discovered as a crash mid-run. A non-terminal embedder passes its own Host
// instead — see src/host.ts's Console/Capabilities shapes and
// src/terminal-host.ts for a reference implementation.
//
// The program's output — every `print` call and its final value, each already
// rendered to text by the interpreter — is streamed to the Host's console
// capability you pass; `result.value` is that same final value as a structured RuntimeValue (for a
// crash, `result.kind` is 'error' and carries the RuntimeError instead).
//
// `program` is non-null whenever typechecking itself ran — even for a
// program with type errors, it always returns a fully-typed tree for tooling
// (agenda/typechecker-refactor.md Phase 5) — so the diagnostics check above, not `program`'s
// nullness, is what decides whether it's safe to execute.
//
// The individual stages are also re-exported for tools that need
// intermediate results (e.g. tokens, or the untyped AST):
//
//   const { tokens, errorMarkers } = tokenize(src);
//   const { program } = parseTokens(tokens);
//   const { program: typedProgram } = typecheck(program!, src, terminalHost.capabilities);

export { tokenize } from './lexer/index.js';
export type { LexResult } from './lexer/index.js';

// The token surface, for tools that consume the (lossless) token stream
// directly — e.g. a syntax highlighter: walk `tokens`, wrap each token's raw
// `text` in a span of its `syntaxClass`, skipping `isTrivia` kinds if desired.
export { isTrivia } from './lexer/token.js';
export type { Token, TokenKind } from './lexer/token.js';
export { syntaxClass } from './lexer/syntax-class.js';
export type { SyntaxClass } from './lexer/syntax-class.js';
export type { Span, Position } from './span.js';

export { parse, parseTokens } from './parser/index.js';
export type { ParseResult } from './parser/index.js';
export type { Program, ProgramArg } from './parser/ast.js';

export { typecheck } from './check/index.js';
export type { TypedResult } from './check/index.js';
export type { TypedProgram } from './parser/typed-ast.js';

export {
  Environment,
  evaluateExpr,
  executeStmt,
  executeProgram,
  ProgramInputs,
} from './interpreter.js';
export type { RuntimeValue, RuntimeResult, AssignResult, ScalarValue } from './interpreter.js';

export type { Host, Capabilities, Console } from './host.js';
export { terminalHost } from './terminal-host.js';

export type { RuntimeError } from './errors/runtime-error.js';

export { formatExpr, formatStmt, formatValue, valueToString } from './parser/printer.js';
export { formatTypedStmt } from './parser/typed-printer.js';

export * from './types/types.js';

export { ERRORS, byCode } from './errors/index.js';
export type { ErrorCode } from './errors/index.js';
export type { ErrorEntry, Category } from './errors/types.js';
export type { Diagnostic } from './errors/elaborate.js';

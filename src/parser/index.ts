import type { Token } from '../lexer/token.js';
import type { Marker } from '../errors/marker.js';
import { Lexer } from '../lexer/index.js';
import type { Program, Statement } from './ast.js';
import { TokenStream } from './token-stream.js';
import { parseStmt, parseBlock } from './stmt.js';
import { parseParam } from './type-expr.js';
import { typecheck } from '../check/index.js';
import type { TypedResult } from '../check/index.js';
import type { Capabilities } from '../host.js';
import { elaborate } from '../errors/elaborate.js';

export interface ParseResult {
  program: Program | null;
  errorMarkers: Marker[];
}

// 'program (name: Type, …) { … }' — the entry point spelled as a function
// (whitepaper §11): a non-empty input list and a body block. Any `leading`
// statements parsed before it (declarations, or plain statements — anything is
// allowed *before* 'program') run first, so the flattened `stmts` is
// leading-then-body and downstream a wrapped program is indistinguishable from a
// bare one. An empty input list ('program ()') is banned (S0028) — a program
// with no inputs is written as a bare statement sequence, no 'program' at all —
// and nothing may follow the block (S0030): 'program' is always the last thing.
const parseProgramForm = (ts: TokenStream, leading: Statement[]): Program | null => {
  ts.advance(); // consume 'program'

  const open = ts.expect('LPAREN', 'S0010');
  if (open === null) return null;

  const parsed = ts.parseSeparated(() => parseParam(ts), 'COMMA', 'RPAREN', 'S0001', false, open.span);
  if (parsed === null) return null;

  if (parsed.items.length === 0) {
    ts.report('S0028', { start: open.span.start, end: parsed.close.span.end });
    return null;
  }

  const openBrace = ts.expect('LBRACE', 'S0009');
  if (openBrace === null) return null;

  const body = parseBlock(ts, openBrace);
  if (body === null) return null;

  // The body must do something: an empty '{ }' runs nothing and uses none of the
  // inputs, so it's banned (S0029) — the counterpart of the empty-input ban
  // (S0028). Reported but not fatal, so a trailing-content error can still fire.
  if (body.stmts.length === 0) {
    ts.report('S0029', body.span);
  }

  // Nothing follows the 'program' block — anything can go *before* it, nothing
  // after (its closing '}' ends the file).
  if (ts.peek().kind !== 'EOF') {
    ts.report('S0030', ts.peek().span);
    return null;
  }

  // The leading statements run first (Done-required setup); the body begins
  // right after them, which is where the inputs come into scope.
  return { args: parsed.items, stmts: [...leading, ...body.stmts], bodyStart: leading.length };
};

// A whole program is one of two shapes (whitepaper §11): a bare sequence of
// top-level statements whose last value is the output, or that same sequence
// followed by a 'program (…) { … }' form that adds typed inputs and holds the
// executable body. Either way it's parsed as one statement list; when it reaches
// a 'program' the soft-stop hands control to parseProgramForm, which folds the
// statements seen so far in ahead of the body.
const parseProgram = (ts: TokenStream): Program | null => {
  const parsed = ts.parseSeparated(
    () => parseStmt(ts), 'SEMICOLON', 'EOF', 'S0006', true, null, 'KW_PROGRAM',
  );
  if (parsed === null) return null;

  // Imports must lead the file (whitepaper §10): they group at the very top,
  // above every other statement (and above 'program'). Once any non-import
  // top-level statement has appeared, a later 'import' is out of place (S0043).
  // Imports nested inside a body are caught separately, in parseBlock (S0042).
  let seenNonImport = false;
  for (const stmt of parsed.items) {
    if (stmt.kind !== 'import') seenNonImport = true;
    else if (seenNonImport) ts.report('S0043', stmt.span);
  }

  if (parsed.close.kind === 'KW_PROGRAM') {
    return parseProgramForm(ts, parsed.items);
  }

  // Bare form: no 'program', no inputs — every statement is body (bodyStart 0).
  return { args: [], stmts: parsed.items, bodyStart: 0 };
};

export const parseTokens = (tokens: Token[]): ParseResult => {
  const ts = new TokenStream(tokens);
  const program = parseProgram(ts);
  return { program, errorMarkers: ts.errors };
}

export const parse = (src: string, capabilities: Capabilities): TypedResult => {
  const lexResult = new Lexer(src).tokenize();
  if (lexResult.errorMarkers.length > 0) {
    return {
      program: null,
      diagnostics: lexResult.errorMarkers.map(marker => elaborate(marker, src))
    };
  }

  const parseResult = parseTokens(lexResult.tokens);
  if (parseResult.program === null || parseResult.errorMarkers.length > 0) {
    return { program: null, diagnostics: parseResult.errorMarkers.map(marker => elaborate(marker, src)) };
  }

  return typecheck(parseResult.program, src, capabilities);
}

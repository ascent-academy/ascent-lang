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

const parseProgramForm = (ts: TokenStream, leading: Statement[]): Program | null => {
  ts.advance();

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

  if (body.stmts.length === 0) {
    ts.report('S0029', body.span);
  }

  if (ts.peek().kind !== 'EOF') {
    ts.report('S0030', ts.peek().span);
    return null;
  }

  return { args: parsed.items, stmts: [...leading, ...body.stmts], bodyStart: leading.length };
};

const parseProgram = (ts: TokenStream): Program | null => {
  const parsed = ts.parseSeparated(
    () => parseStmt(ts), 'SEMICOLON', 'EOF', 'S0006', true, null, 'KW_PROGRAM',
  );
  if (parsed === null) return null;

  let seenNonImport = false;
  for (const stmt of parsed.items) {
    if (stmt.kind !== 'import') seenNonImport = true;
    else if (seenNonImport) ts.report('S0043', stmt.span);
  }

  if (parsed.close.kind === 'KW_PROGRAM') {
    return parseProgramForm(ts, parsed.items);
  }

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

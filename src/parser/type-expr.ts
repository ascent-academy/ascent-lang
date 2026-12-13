import type { Position } from '../lexer/token.js';
import type { TypeExpr, FnParam, ProgramArg, ArgType } from './ast.js';
import type { TokenStream } from './token-stream.js';

function parseFnType(ts: TokenStream, async: boolean, startPos?: Position): TypeExpr | null {
  const fnTok = ts.advance();
  const start = startPos ?? fnTok.span.start;

  const open = ts.expect('LPAREN', 'S0010');
  if (open === null) return null;

  const parsed = ts.parseSeparated(() => parseTypeExpr(ts), 'COMMA', 'RPAREN', 'S0001', false, open.span);
  if (parsed === null) return null;

  if (ts.expect('ARROW', 'S0025') === null) return null;

  const result = parseTypeExpr(ts);
  if (result === null) return null;

  return { kind: 'FnType', params: parsed.items, result, async, span: { start, end: result.span.end } };
}

function parsePostfixType(ts: TokenStream): TypeExpr | null {
  const tok = ts.peek();

  let base: TypeExpr;
  if (tok.kind === 'KW_ASYNC') {
    const asyncTok = ts.advance();
    const next = ts.peek();
    if (next.kind !== 'TYPE_NAME' || next.value !== 'Fn') {
      ts.report('S0037', next.span);
      return null;
    }
    const fnType = parseFnType(ts, true, asyncTok.span.start);
    if (fnType === null) return null;
    base = fnType;
  } else if (tok.kind === 'LPAREN') {
    ts.advance();
    const inner = parseTypeExpr(ts);
    if (inner === null) return null;
    if (ts.expect('RPAREN', 'S0001', [{ role: 'opener', span: tok.span }]) === null) return null;
    base = inner;
  } else if (tok.kind === 'DONE_LIT') {
    ts.advance();
    base = { kind: 'TypeName', name: 'Done', span: tok.span };
  } else if (tok.kind !== 'TYPE_NAME') {
    ts.report('S0012', tok.span);
    return null;
  } else if (tok.value === 'Fn') {
    const fnType = parseFnType(ts, false);
    if (fnType === null) return null;
    base = fnType;
  } else if (tok.value === 'List') {
    ts.advance();
    if (ts.expect('LT', 'S0012') === null) return null;

    const elem = parseTypeExpr(ts);
    if (elem === null) return null;

    const gt = ts.expect('GT', 'S0012');
    if (gt === null) return null;

    base = { kind: 'ListType', elem, span: { start: tok.span.start, end: gt.span.end } };
  } else if (tok.value === 'Task') {
    ts.advance();
    if (ts.expect('LT', 'S0012') === null) return null;

    const elem = parseTypeExpr(ts);
    if (elem === null) return null;

    const gt = ts.expect('GT', 'S0012');
    if (gt === null) return null;

    base = { kind: 'TaskType', elem, span: { start: tok.span.start, end: gt.span.end } };
  } else if (tok.value === 'Pair') {
    ts.advance();
    if (ts.expect('LT', 'S0012') === null) return null;

    const first = parseTypeExpr(ts);
    if (first === null) return null;
    if (ts.expect('COMMA', 'S0045') === null) return null;
    const second = parseTypeExpr(ts);
    if (second === null) return null;

    const gt = ts.expect('GT', 'S0012');
    if (gt === null) return null;

    base = { kind: 'PairType', first, second, span: { start: tok.span.start, end: gt.span.end } };
  } else if (tok.value === 'Entry') {
    ts.advance();
    if (ts.expect('LT', 'S0012') === null) return null;

    const key = parseTypeExpr(ts);
    if (key === null) return null;
    if (ts.expect('COMMA', 'S0045') === null) return null;
    const value = parseTypeExpr(ts);
    if (value === null) return null;

    const gt = ts.expect('GT', 'S0012');
    if (gt === null) return null;

    base = { kind: 'EntryType', key, value, span: { start: tok.span.start, end: gt.span.end } };
  } else {
    ts.advance();
    base = { kind: 'TypeName', name: tok.value, span: tok.span };
  }

  while (ts.peek().kind === 'QUESTION' || ts.peek().kind === 'QUESTION_QUESTION') {
    const q = ts.advance();
    const marks = q.kind === 'QUESTION_QUESTION' ? 2 : 1;
    for (let i = 0; i < marks; i++) {
      base = { kind: 'OptionalType', elem: base, span: { start: base.span.start, end: q.span.end } };
    }
  }

  return base;
}

export function parseTypeExpr(ts: TokenStream): TypeExpr | null {
  const ok = parsePostfixType(ts);
  if (ok === null) return null;

  if (ts.peek().kind !== 'KW_ORFAIL') return ok;
  ts.advance();

  const err = parsePostfixType(ts);
  if (err === null) return null;

  return { kind: 'ResultType', ok, err, span: { start: ok.span.start, end: err.span.end } };
}

export function parseParam(ts: TokenStream): ProgramArg | null {
  const nameTok = ts.peek();
  if (nameTok.kind !== 'SLOT') {
    ts.report('S0007', nameTok.span);
    return null;
  }
  ts.advance();

  if (ts.expect('COLON', 'S0011') === null) return null;

  const typeTok = ts.peek();
  const ARG_SCALARS = ['Int', 'Float', 'Bool', 'String'];
  if (typeTok.kind !== 'TYPE_NAME' || !ARG_SCALARS.includes(typeTok.value)) {
    ts.report('S0012', typeTok.span);
    return null;
  }
  ts.advance();

  return { name: nameTok.value, type: typeTok.value as ArgType };
}

export function parseFnParam(ts: TokenStream): FnParam | null {
  const nameTok = ts.peek();
  if (nameTok.kind !== 'SLOT') {
    ts.report('S0007', nameTok.span);
    return null;
  }
  ts.advance();

  if (ts.expect('COLON', 'S0011') === null) return null;

  const type = parseTypeExpr(ts);
  if (type === null) return null;

  return { name: nameTok.value, nameSpan: nameTok.span, type, span: { start: nameTok.span.start, end: type.span.end } };
}

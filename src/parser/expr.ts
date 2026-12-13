import type { Token, TokenKind, Span } from '../lexer/token.js';
import type { Expr, Block, BinaryOp, UnaryOp, TemplatePart, FieldInit, WithUpdate, PathStep, TryElse } from './ast.js';
import type { TokenStream } from './token-stream.js';
import { parseBlock, parseIf, parseMatch } from './stmt.js';
import { parseTypeExpr, parseFnParam } from './type-expr.js';
import { dedent, type RawChunk } from './dedent.js';

const BP = {
  WITH: 1,
  OR: 2,
  AND: 3,
  NOT: 4,
  COMPARISON: 5,
  COALESCE: 6,
  RANGE: 7,
  ADDITIVE: 8,
  MULTIPLICATIVE: 9,
  UNARY: 10,
  POSTFIX: 10,
  EXPONENT: 10,
} as const;

const INFIX_OPS: Partial<Record<TokenKind, { op: BinaryOp; bp: number; assoc: 'left' | 'right' | 'none' }>> = {
  KW_OR: { op: 'or', bp: BP.OR, assoc: 'left' },
  KW_AND: { op: 'and', bp: BP.AND, assoc: 'left' },
  EQ_EQ: { op: '==', bp: BP.COMPARISON, assoc: 'none' },
  BANG_EQ: { op: '!=', bp: BP.COMPARISON, assoc: 'none' },
  LT: { op: '<', bp: BP.COMPARISON, assoc: 'none' },
  LT_EQ: { op: '<=', bp: BP.COMPARISON, assoc: 'none' },
  GT: { op: '>', bp: BP.COMPARISON, assoc: 'none' },
  GT_EQ: { op: '>=', bp: BP.COMPARISON, assoc: 'none' },
  PLUS: { op: '+', bp: BP.ADDITIVE, assoc: 'left' },
  MINUS: { op: '-', bp: BP.ADDITIVE, assoc: 'left' },
  STAR: { op: '*', bp: BP.MULTIPLICATIVE, assoc: 'left' },
  SLASH: { op: '/', bp: BP.MULTIPLICATIVE, assoc: 'left' },
  KW_DIV: { op: 'div', bp: BP.MULTIPLICATIVE, assoc: 'left' },
  KW_MOD: { op: 'mod', bp: BP.MULTIPLICATIVE, assoc: 'left' },
  STAR_STAR: { op: '**', bp: BP.EXPONENT, assoc: 'right' },
};

const POSTFIX_OPS: Partial<Record<TokenKind, { bp: number }>> = {
  DOT: { bp: BP.POSTFIX },
  LBRACKET: { bp: BP.POSTFIX },
  LPAREN: { bp: BP.POSTFIX },
};

const PREFIX_OPS: Partial<Record<TokenKind, { op: UnaryOp; bp: number }>> = {
  MINUS: { op: '-', bp: BP.UNARY },
  KW_NOT: { op: 'not', bp: BP.NOT },
};

export function parseExpr(ts: TokenStream, minBp = 0): Expr | null {
  let left = parseAtom(ts);
  if (left === null) {
    return null;
  }

  let chained = false;

  while (true) {
    const kind = ts.peek().kind;

    const postfix = POSTFIX_OPS[kind];
    if (postfix !== undefined) {
      if (postfix.bp < minBp) break;
      left = kind === 'DOT' ? parseDotAccess(ts, left)
        : kind === 'LBRACKET' ? parseIndex(ts, left)
        : parseApply(ts, left);
      if (left === null) return null;
      continue;
    }

    if (kind === 'DOTDOT') {
      if (BP.RANGE < minBp) break;
      ts.advance();
      const hi = parseExpr(ts, BP.RANGE + 1);
      if (hi === null) return null;
      left = { kind: 'range', lo: left, hi, span: { start: left.span.start, end: hi.span.end } };
      continue;
    }

    if (kind === 'QUESTION_QUESTION') {
      if (BP.COALESCE < minBp) break;
      ts.advance();
      const right = parseExpr(ts, BP.COALESCE);
      if (right === null) return null;
      left = { kind: 'coalesce', left, right, span: { start: left.span.start, end: right.span.end } };
      continue;
    }

    if (kind === 'KW_WITH') {
      if (BP.WITH < minBp) break;
      const updated = parseWith(ts, left);
      if (updated === null) return null;
      left = updated;
      continue;
    }

    const infix = INFIX_OPS[kind];
    if (infix === undefined || infix.bp < minBp) {
      break;
    }

    if (infix.assoc === 'none') {
      if (chained) {
        ts.report('S0005', ts.peek().span);
        return null;
      }
      chained = true;
    }

    ts.advance();

    const right = parseExpr(ts, infix.assoc === 'right' ? infix.bp : infix.bp + 1);
    if (right === null) {
      return null;
    }

    left = {
      kind: 'binary',
      op: infix.op,
      left,
      right,
      span: { start: left.span.start, end: right.span.end }
    };
  }

  return left;
}

function parseDotAccess(ts: TokenStream, receiver: Expr): Expr | null {
  ts.advance();

  const memberTok = ts.peek();
  if (memberTok.kind !== 'SLOT') {
    ts.report('S0013', memberTok.span);
    return null;
  }
  ts.advance();

  if (ts.peek().kind !== 'LPAREN') {
    return {
      kind: 'fieldAccess',
      receiver,
      field: memberTok.value,
      fieldSpan: memberTok.span,
      span: { start: receiver.span.start, end: memberTok.span.end },
    };
  }
  const openParen = ts.advance();

  const parsed = ts.parseSeparated(() => parseExpr(ts), 'COMMA', 'RPAREN', 'S0001', false, openParen.span);
  if (parsed === null) return null;

  return {
    kind: 'methodCall',
    receiver,
    method: memberTok.value,
    args: parsed.items,
    span: { start: receiver.span.start, end: parsed.close.span.end },
  };
}

function parseApply(ts: TokenStream, callee: Expr): Expr | null {
  const openParen = ts.advance();
  const parsed = ts.parseSeparated(() => parseExpr(ts), 'COMMA', 'RPAREN', 'S0001', false, openParen.span);
  if (parsed === null) return null;

  return {
    kind: 'apply',
    callee,
    args: parsed.items,
    span: { start: callee.span.start, end: parsed.close.span.end },
  };
}

function parseIndex(ts: TokenStream, list: Expr): Expr | null {
  const openBracket = ts.advance();

  const index = parseExpr(ts);
  if (index === null) return null;

  const rbracket = ts.expect('RBRACKET', 'S0003', [{ role: 'opener', span: openBracket.span }]);
  if (rbracket === null) return null;

  return {
    kind: 'index',
    list,
    index,
    span: { start: list.span.start, end: rbracket.span.end },
  };
}

function parseAtom(ts: TokenStream): Expr | null {
  const tok = ts.peek();

  if (tok.kind === 'INT_LIT') {
    ts.advance();
    return {
      kind: 'literal',
      valueType: 'Int',
      value: BigInt(tok.value),
      span: tok.span
    };
  }

  if (tok.kind === 'FLOAT_LIT') {
    ts.advance();
    return {
      kind: 'literal',
      valueType: 'Float',
      value: parseFloat(tok.value),
      span: tok.span
    };
  }

  if (tok.kind === 'STR_PART' || tok.kind === 'STR_PART_END') {
    return parseStringTemplate(ts);
  }

  if (tok.kind === 'MSTR_PART' || tok.kind === 'MSTR_PART_END') {
    return parseMultilineStringTemplate(ts);
  }

  if (tok.kind === 'BOOL_LIT') {
    ts.advance();
    return {
      kind: 'literal',
      valueType: 'Bool',
      value: tok.value === 'True',
      span: tok.span
    };
  }

  if (tok.kind === 'NONE_LIT') {
    ts.advance();
    return { kind: 'literal', valueType: 'None', span: tok.span };
  }

  if (tok.kind === 'DONE_LIT') {
    ts.advance();
    return { kind: 'literal', valueType: 'Done', span: tok.span };
  }

  if (tok.kind === 'SLOT') {
    ts.advance();
    if (ts.peek().kind === 'BANG') {
      return parseAsyncCall(ts, tok);
    }
    if (ts.peek().kind === 'LPAREN') {
      return parseCall(ts, tok);
    }
    return { kind: 'slot', name: tok.value, span: tok.span };
  }

  if (tok.kind === 'TYPE_NAME') {
    ts.advance();
    if (ts.peek().kind === 'LBRACE') {
      return parseConstruct(ts, tok);
    }
    return { kind: 'construct', typeName: tok.value, typeNameSpan: tok.span, fields: [], braces: false, span: tok.span };
  }

  if (tok.kind === 'LPAREN') {
    ts.advance();
    const inner = parseExpr(ts);
    if (inner === null) {
      return null;
    }
    const closing = ts.peek();
    if (closing.kind !== 'RPAREN') {
      ts.report('S0001', closing.span, [{ role: 'opener', span: tok.span }]);
      return null;
    }
    ts.advance();
    return inner;
  }

  const prefix = PREFIX_OPS[tok.kind];
  if (prefix !== undefined) {
    const start = tok.span.start;
    ts.advance();
    const operand = parseExpr(ts, prefix.bp);
    if (operand === null) {
      return null;
    }
    return { kind: 'unary', op: prefix.op, operand, span: { start, end: operand.span.end } };
  }

  if (tok.kind === 'LBRACKET') {
    return parseList(ts);
  }

  if (tok.kind === 'LBRACE') {
    ts.report('S0044', tok.span);
    return null;
  }

  if (tok.kind === 'KW_IF') {
    return parseIf(ts);
  }

  if (tok.kind === 'KW_MATCH') {
    return parseMatch(ts);
  }

  if (tok.kind === 'KW_FN') {
    return parseFn(ts, false);
  }

  if (tok.kind === 'KW_ASYNC') {
    const asyncTok = ts.advance();
    if (ts.peek().kind !== 'KW_FN') {
      ts.report('S0037', ts.peek().span);
      return null;
    }
    return parseFn(ts, true, asyncTok.span);
  }

  if (tok.kind === 'KW_AWAIT') {
    return parseAwait(ts);
  }

  if (tok.kind === 'KW_RETURN') {
    return parseReturn(ts);
  }

  if (tok.kind === 'KW_ABORT') {
    return parseAbort(ts);
  }

  if (tok.kind === 'KW_TRY') {
    return parseTry(ts);
  }

  ts.report('S0004', tok.span);
  return null;
}

function parseTry(ts: TokenStream): Expr | null {
  const tryTok = ts.advance();

  const subject = parseExpr(ts);
  if (subject === null) return null;

  let elseClause: TryElse | null = null;
  if (ts.peek().kind === 'KW_ELSE') {
    const elseTok = ts.advance();

    let binding: { name: string; span: Span } | null = null;
    if (ts.peek().kind === 'SLOT') {
      const nameTok = ts.advance();
      binding = { name: nameTok.value, span: nameTok.span };
    }

    if (ts.expect('ARROW', 'S0036') === null) return null;

    const body = parseExpr(ts);
    if (body === null) return null;

    elseClause = { binding, body, span: { start: elseTok.span.start, end: body.span.end } };
  }

  const end = (elseClause ?? subject).span.end;
  return { kind: 'try', subject, elseClause, span: { start: tryTok.span.start, end } };
}

const RETURN_TERMINATORS: readonly TokenKind[] = ['SEMICOLON', 'RBRACE', 'RPAREN', 'RBRACKET', 'COMMA', 'EOF'];

function parseReturn(ts: TokenStream): Expr | null {
  const retTok = ts.advance();

  if (RETURN_TERMINATORS.includes(ts.peek().kind)) {
    return { kind: 'return', value: null, span: retTok.span };
  }

  const value = parseExpr(ts);
  if (value === null) return null;

  return { kind: 'return', value, span: { start: retTok.span.start, end: value.span.end } };
}

function parseAbort(ts: TokenStream): Expr | null {
  const abortTok = ts.advance();

  const reason = parseExpr(ts);
  if (reason === null) return null;

  return { kind: 'abort', reason, span: { start: abortTok.span.start, end: reason.span.end } };
}

function parseFn(ts: TokenStream, async: boolean, startSpan?: Span): Expr | null {
  const fnTok = ts.advance();
  const spanStart = (startSpan ?? fnTok.span).start;

  const open = ts.expect('LPAREN', 'S0010');
  if (open === null) return null;

  const parsed = ts.parseSeparated(() => parseFnParam(ts), 'COMMA', 'RPAREN', 'S0001', false, open.span);
  if (parsed === null) return null;

  if (ts.expect('COLON', 'S0024') === null) return null;

  const returnType = parseTypeExpr(ts);
  if (returnType === null) return null;

  const body = parseFnBody(ts);
  if (body === null) return null;

  return {
    kind: 'fn',
    params: parsed.items,
    returnType,
    body,
    async,
    span: { start: spanStart, end: body.span.end },
  };
}

function parseAsyncCall(ts: TokenStream, callee: Token): Expr | null {
  ts.advance();

  const open = ts.expect('LPAREN', 'S0038');
  if (open === null) return null;

  const parsed = ts.parseSeparated(() => parseExpr(ts), 'COMMA', 'RPAREN', 'S0001', false, open.span);
  if (parsed === null) return null;

  return {
    kind: 'asyncCall',
    callee: callee.value,
    args: parsed.items,
    span: { start: callee.span.start, end: parsed.close.span.end },
  };
}

function parseAwait(ts: TokenStream): Expr | null {
  const awaitTok = ts.advance();

  const task = parseExpr(ts, BP.UNARY);
  if (task === null) return null;

  return { kind: 'await', task, span: { start: awaitTok.span.start, end: task.span.end } };
}

function parseFnBody(ts: TokenStream): Block | null {
  if (ts.expect('FAT_ARROW', 'S0026') === null) return null;

  const tok = ts.peek();
  if (tok.kind === 'LBRACE') {
    return parseBlock(ts, ts.advance());
  }

  const expr = parseExpr(ts);
  if (expr === null) return null;

  return { kind: 'block', stmts: [{ kind: 'expr', expr, span: expr.span }], span: expr.span };
}

function parseStringTemplate(ts: TokenStream): Expr | null {
  const first = ts.advance();
  if (first.kind === 'STR_PART_END') {
    return { kind: 'literal', valueType: 'String', value: first.value, span: first.span };
  }

  const start = first.span.start;
  const parts: TemplatePart[] = [{ kind: 'text', value: first.value }];
  let end = first.span.end;

  while (true) {
    const hole = parseExpr(ts);
    if (hole === null) return null;
    parts.push({ kind: 'hole', expr: hole });

    const chunk = ts.peek();
    if (chunk.kind !== 'STR_PART' && chunk.kind !== 'STR_PART_END') {
      ts.report('S0014', chunk.span);
      return null;
    }
    ts.advance();
    parts.push({ kind: 'text', value: chunk.value });
    end = chunk.span.end;
    if (chunk.kind === 'STR_PART_END') break;
  }

  return { kind: 'template', parts, span: { start, end } };
}

function parseMultilineStringTemplate(ts: TokenStream): Expr | null {
  const first = ts.advance();
  const start = first.span.start;
  const rawChunks: RawChunk[] = [{ raw: first.value, span: first.span }];
  const holes: Expr[] = [];
  let end = first.span.end;
  let last = first;

  while (last.kind !== 'MSTR_PART_END') {
    const hole = parseExpr(ts);
    if (hole === null) return null;
    holes.push(hole);

    const chunk = ts.peek();
    if (chunk.kind !== 'MSTR_PART' && chunk.kind !== 'MSTR_PART_END') {
      ts.report('S0014', chunk.span);
      return null;
    }
    ts.advance();
    rawChunks.push({ raw: chunk.value, span: chunk.span });
    end = chunk.span.end;
    last = chunk;
  }

  const { texts, errors } = dedent(rawChunks, last.dedentMargin ?? 0);
  for (const e of errors) ts.report(e.code, e.span);
  if (errors.length > 0) return null;

  if (holes.length === 0) {
    return { kind: 'literal', valueType: 'String', value: texts[0]!, span: { start, end } };
  }

  const parts: TemplatePart[] = [];
  for (let i = 0; i < texts.length; i++) {
    parts.push({ kind: 'text', value: texts[i]! });
    if (i < holes.length) parts.push({ kind: 'hole', expr: holes[i]! });
  }
  return { kind: 'template', parts, span: { start, end } };
}

function parseCall(ts: TokenStream, callee: Token): Expr | null {
  const openParen = ts.advance();
  const parsed = ts.parseSeparated(() => parseExpr(ts), 'COMMA', 'RPAREN', 'S0001', false, openParen.span);
  if (parsed === null) return null;

  return {
    kind: 'call',
    callee: callee.value,
    args: parsed.items,
    span: { start: callee.span.start, end: parsed.close.span.end },
  };
}

function parseFieldInit(ts: TokenStream): FieldInit | null {
  const nameTok = ts.peek();
  if (nameTok.kind !== 'SLOT') {
    ts.report('S0020', nameTok.span);
    return null;
  }
  ts.advance();

  if (ts.expect('COLON', 'S0021') === null) return null;

  const value = parseExpr(ts);
  if (value === null) return null;

  return { name: nameTok.value, nameSpan: nameTok.span, value, span: { start: nameTok.span.start, end: value.span.end } };
}

function parseConstruct(ts: TokenStream, typeNameTok: Token): Expr | null {
  const open = ts.advance();
  const parsed = ts.parseSeparated(() => parseFieldInit(ts), 'COMMA', 'RBRACE', 'S0002', false, open.span);
  if (parsed === null) return null;

  return {
    kind: 'construct',
    typeName: typeNameTok.value,
    typeNameSpan: typeNameTok.span,
    fields: parsed.items,
    braces: true,
    span: { start: typeNameTok.span.start, end: parsed.close.span.end },
  };
}

function parseWith(ts: TokenStream, base: Expr): Expr | null {
  ts.advance();

  if (ts.peek().kind === 'LBRACE') {
    const open = ts.advance();
    const parsed = ts.parseSeparated(() => parseWithUpdate(ts), 'COMMA', 'RBRACE', 'S0002', false, open.span);
    if (parsed === null) return null;

    if (parsed.items.length === 0) {
      ts.report('S0033', { start: open.span.start, end: parsed.close.span.end });
      return null;
    }

    return {
      kind: 'with',
      base,
      updates: parsed.items,
      braces: true,
      span: { start: base.span.start, end: parsed.close.span.end },
    };
  }

  const update = parseWithUpdate(ts);
  if (update === null) return null;

  return {
    kind: 'with',
    base,
    updates: [update],
    braces: false,
    span: { start: base.span.start, end: update.span.end },
  };
}

function parseWithUpdate(ts: TokenStream): WithUpdate | null {
  const path = parseUpdatePath(ts);
  if (path === null) return null;

  if (ts.expect('EQUALS', 'S0032') === null) return null;

  const value = parseExpr(ts);
  if (value === null) return null;

  return { path, value, span: { start: path[0]!.span.start, end: value.span.end } };
}

function parseUpdatePath(ts: TokenStream): PathStep[] | null {
  const steps: PathStep[] = [];

  const first = ts.peek();
  if (first.kind === 'LBRACKET') {
    const step = parseIndexStep(ts);
    if (step === null) return null;
    steps.push(step);
  } else if (first.kind === 'SLOT') {
    ts.advance();
    steps.push({ kind: 'field', field: first.value, fieldSpan: first.span, span: first.span });
  } else {
    ts.report('S0031', first.span);
    return null;
  }

  for (; ;) {
    const tok = ts.peek();
    if (tok.kind === 'DOT') {
      ts.advance();
      const nameTok = ts.peek();
      if (nameTok.kind !== 'SLOT') {
        ts.report('S0013', nameTok.span);
        return null;
      }
      ts.advance();
      steps.push({ kind: 'field', field: nameTok.value, fieldSpan: nameTok.span, span: { start: tok.span.start, end: nameTok.span.end } });
    } else if (tok.kind === 'LBRACKET') {
      const step = parseIndexStep(ts);
      if (step === null) return null;
      steps.push(step);
    } else {
      break;
    }
  }

  return steps;
}

function parseIndexStep(ts: TokenStream): PathStep | null {
  const open = ts.advance();
  const index = parseExpr(ts);
  if (index === null) return null;
  const close = ts.expect('RBRACKET', 'S0003', [{ role: 'opener', span: open.span }]);
  if (close === null) return null;
  return { kind: 'index', index, span: { start: open.span.start, end: close.span.end } };
}

function parseList(ts: TokenStream): Expr | null {
  const openTok = ts.advance();
  const parsed = ts.parseSeparated(() => parseExpr(ts), 'COMMA', 'RBRACKET', 'S0003', false, openTok.span);
  if (parsed === null) return null;

  return { kind: 'list', elements: parsed.items, span: { start: openTok.span.start, end: parsed.close.span.end } };
}

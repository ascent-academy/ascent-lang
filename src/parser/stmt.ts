import type { ErrorCode } from '../errors/index.js';
import type { Token } from '../lexer/token.js';
import type { Expr, Statement, Block, If, Match, MatchArm, Pattern, LiteralPattern, TypeExpr, FieldDecl, VariantDecl, BindTarget, FieldPattern, ImportClause, ImportName } from './ast.js';
import type { TokenStream } from './token-stream.js';
import { parseExpr } from './expr.js';
import { parseTypeExpr } from './type-expr.js';

export function parseBlock(ts: TokenStream, openTok?: Token): Block | null {
  openTok ??= ts.advance();
  const parsed = ts.parseSeparated(() => parseStmt(ts), 'SEMICOLON', 'RBRACE', 'S0002', true, openTok.span);
  if (parsed === null) return null;

  for (const stmt of parsed.items) {
    if (stmt.kind === 'import') ts.report('S0042', stmt.span);
  }

  return { kind: 'block', stmts: parsed.items, span: { start: openTok.span.start, end: parsed.close.span.end } };
}

function parseCond(ts: TokenStream): Expr | null {
  const open = ts.expect('LPAREN', 'S0010');
  if (open === null) return null;

  const cond = parseExpr(ts);
  if (cond === null) {
    return null;
  }

  if (ts.expect('RPAREN', 'S0001', [{ role: 'opener', span: open.span }]) === null) return null;

  return cond;
}

function parseRequiredBlock(ts: TokenStream): Block | null {
  const openTok = ts.expect('LBRACE', 'S0009');
  if (openTok === null) return null;
  return parseBlock(ts, openTok);
}

export function parseIf(ts: TokenStream): If | null {
  const ifTok = ts.advance();

  const cond = parseCond(ts);
  if (cond === null) {
    return null;
  }

  const thenBlock = parseRequiredBlock(ts);
  if (thenBlock === null) {
    return null;
  }

  let elseBranch: Block | If | null = null;
  if (ts.peek().kind === 'KW_ELSE') {
    ts.advance();
    elseBranch = ts.peek().kind === 'KW_IF' ? parseIf(ts) : parseRequiredBlock(ts);
    if (elseBranch === null) {
      return null;
    }
  }

  return {
    kind: 'if',
    cond,
    then: thenBlock,
    else: elseBranch,
    span: { start: ifTok.span.start, end: (elseBranch ?? thenBlock).span.end },
  };
}

export function parseMatch(ts: TokenStream): Match | null {
  const matchTok = ts.advance();

  const subject = parseExpr(ts);
  if (subject === null) {
    return null;
  }

  const open = ts.expect('LBRACE', 'S0034');
  if (open === null) return null;

  const parsed = ts.parseSeparated(() => parseMatchArm(ts), 'COMMA', 'RBRACE', 'S0002', false, open.span);
  if (parsed === null) return null;

  return {
    kind: 'match',
    subject,
    arms: parsed.items,
    span: { start: matchTok.span.start, end: parsed.close.span.end },
  };
}

function parseMatchArm(ts: TokenStream): MatchArm | null {
  const pattern = parsePattern(ts);
  if (pattern === null) {
    return null;
  }

  if (ts.expect('ARROW', 'S0036') === null) return null;

  const body = ts.peek().kind === 'LBRACE' ? parseBlock(ts) : parseExpr(ts);
  if (body === null) {
    return null;
  }

  return { pattern, body, span: { start: pattern.span.start, end: body.span.end } };
}

function parsePattern(ts: TokenStream): Pattern | null {
  const tok = ts.peek();
  if (tok.kind === 'KW_ELSE') {
    ts.advance();
    return { kind: 'elsePattern', span: tok.span };
  }
  if (tok.kind === 'NONE_LIT') {
    ts.advance();
    return { kind: 'nonePattern', span: tok.span };
  }
  if (tok.kind === 'SLOT') {
    ts.advance();
    return { kind: 'bindingPattern', name: tok.value, nameSpan: tok.span, span: tok.span };
  }
  if (tok.kind === 'TYPE_NAME') {
    ts.advance();
    return parseVariantPattern(ts, tok);
  }
  return parseLiteralPattern(ts);
}

function parseVariantPattern(ts: TokenStream, tagTok: Token): Pattern | null {
  if (ts.peek().kind !== 'LBRACE') {
    return { kind: 'variantPattern', tag: tagTok.value, tagSpan: tagTok.span, fields: [], span: tagTok.span };
  }
  const open = ts.advance();
  const parsed = ts.parseSeparated(() => parseFieldPattern(ts), 'COMMA', 'RBRACE', 'S0002', false, open.span);
  if (parsed === null) return null;
  const span = { start: tagTok.span.start, end: parsed.close.span.end };
  if (parsed.items.length === 0) {
    ts.report('S0023', span);
  }
  return { kind: 'variantPattern', tag: tagTok.value, tagSpan: tagTok.span, fields: parsed.items, span };
}

function parseLiteralPattern(ts: TokenStream): LiteralPattern | null {
  const tok = ts.peek();

  if (tok.kind === 'MINUS') {
    ts.advance();
    const num = ts.peek();
    if (num.kind === 'INT_LIT') {
      ts.advance();
      return { kind: 'litPattern', valueType: 'Int', value: -BigInt(num.value), span: { start: tok.span.start, end: num.span.end } };
    }
    if (num.kind === 'FLOAT_LIT') {
      ts.advance();
      return { kind: 'litPattern', valueType: 'Float', value: -parseFloat(num.value), span: { start: tok.span.start, end: num.span.end } };
    }
    ts.report('S0035', num.span);
    return null;
  }

  if (tok.kind === 'INT_LIT') {
    ts.advance();
    return { kind: 'litPattern', valueType: 'Int', value: BigInt(tok.value), span: tok.span };
  }
  if (tok.kind === 'FLOAT_LIT') {
    ts.advance();
    return { kind: 'litPattern', valueType: 'Float', value: parseFloat(tok.value), span: tok.span };
  }
  if (tok.kind === 'BOOL_LIT') {
    ts.advance();
    return { kind: 'litPattern', valueType: 'Bool', value: tok.value === 'True', span: tok.span };
  }
  if (isOneLineString(tok)) {
    ts.advance();
    return { kind: 'litPattern', valueType: 'String', value: tok.value, span: tok.span };
  }

  ts.report('S0035', tok.span);
  return null;
}

function parseWhile(ts: TokenStream): Statement | null {
  const whileTok = ts.advance();

  const cond = parseCond(ts);
  if (cond === null) {
    return null;
  }

  const body = parseRequiredBlock(ts);
  if (body === null) {
    return null;
  }

  return { kind: 'while', cond, body, span: { start: whileTok.span.start, end: body.span.end } };
}

function parseFor(ts: TokenStream): Statement | null {
  const forTok = ts.advance();

  const target = parseBindTarget(ts, 'S0015');
  if (target === null) return null;

  if (ts.expect('KW_IN', 'S0016') === null) return null;

  const iterable = parseExpr(ts);
  if (iterable === null) {
    return null;
  }

  const body = parseRequiredBlock(ts);
  if (body === null) {
    return null;
  }

  return {
    kind: 'for',
    target,
    iterable,
    body,
    span: { start: forTok.span.start, end: body.span.end },
  };
}

function parseFieldPattern(ts: TokenStream): FieldPattern | null {
  const nameTok = ts.peek();
  if (nameTok.kind !== 'SLOT') {
    ts.report('S0020', nameTok.span);
    return null;
  }
  ts.advance();

  let bindTok = nameTok;
  if (ts.peek().kind === 'COLON') {
    ts.advance();
    const renamed = ts.peek();
    if (renamed.kind !== 'SLOT') {
      ts.report('S0007', renamed.span);
      return null;
    }
    ts.advance();
    bindTok = renamed;
  }

  return {
    field: nameTok.value, fieldSpan: nameTok.span,
    bind: bindTok.value, bindSpan: bindTok.span,
    span: { start: nameTok.span.start, end: bindTok.span.end },
  };
}

function parseRecordPattern(ts: TokenStream, typeNameTok: Token): BindTarget | null {
  const open = ts.expect('LBRACE', 'S0019');
  if (open === null) return null;
  const parsed = ts.parseSeparated(() => parseFieldPattern(ts), 'COMMA', 'RBRACE', 'S0002', false, open.span);
  if (parsed === null) return null;
  const span = { start: typeNameTok.span.start, end: parsed.close.span.end };
  if (parsed.items.length === 0) {
    ts.report('S0023', span);
  }
  return { kind: 'record', typeName: typeNameTok.value, typeNameSpan: typeNameTok.span, fields: parsed.items, span };
}

function parseBindTarget(ts: TokenStream, missingCode: ErrorCode): BindTarget | null {
  const tok = ts.peek();
  if (tok.kind === 'SLOT') {
    ts.advance();
    return { kind: 'name', name: tok.value, nameSpan: tok.span, span: tok.span };
  }
  if (tok.kind === 'TYPE_NAME') {
    ts.advance();
    return parseRecordPattern(ts, tok);
  }
  ts.report(missingCode, tok.span);
  return null;
}

function parseDecl(ts: TokenStream, kind: 'fix' | 'mut'): Statement | null {
  const kwTok = ts.advance();

  const target = parseBindTarget(ts, 'S0007');
  if (target === null) return null;

  let typeAnnotation: TypeExpr | null = null;
  if (target.kind === 'name' && ts.peek().kind === 'COLON') {
    ts.advance();
    typeAnnotation = parseTypeExpr(ts);
    if (typeAnnotation === null) return null;
  }

  if (ts.expect('EQUALS', 'S0008') === null) return null;

  const init = parseExpr(ts);
  if (init === null) {
    return null;
  }

  return {
    kind,
    target,
    typeAnnotation,
    init,
    span: { start: kwTok.span.start, end: init.span.end },
  };
}

function parseFieldDecl(ts: TokenStream): FieldDecl | null {
  const nameTok = ts.peek();
  if (nameTok.kind !== 'SLOT') {
    ts.report('S0020', nameTok.span);
    return null;
  }
  ts.advance();

  if (ts.expect('COLON', 'S0021') === null) return null;

  const type = parseTypeExpr(ts);
  if (type === null) return null;

  return { name: nameTok.value, nameSpan: nameTok.span, type, span: { start: nameTok.span.start, end: type.span.end } };
}

function parseFields(ts: TokenStream): { fields: FieldDecl[]; close: Token } | null {
  const open = ts.expect('LBRACE', 'S0019');
  if (open === null) return null;
  const parsed = ts.parseSeparated(() => parseFieldDecl(ts), 'COMMA', 'RBRACE', 'S0002', false, open.span);
  if (parsed === null) return null;
  if (parsed.items.length === 0) {
    ts.report('S0023', { start: open.span.start, end: parsed.close.span.end });
  }
  return { fields: parsed.items, close: parsed.close };
}

function parseVariantDecl(ts: TokenStream): VariantDecl | null {
  const tagTok = ts.peek();
  if (tagTok.kind !== 'TYPE_NAME') {
    ts.report('S0022', tagTok.span);
    return null;
  }
  ts.advance();

  if (ts.peek().kind !== 'LBRACE') {
    return { tag: tagTok.value, tagSpan: tagTok.span, fields: [], span: tagTok.span };
  }

  const body = parseFields(ts);
  if (body === null) return null;

  return { tag: tagTok.value, tagSpan: tagTok.span, fields: body.fields, span: { start: tagTok.span.start, end: body.close.span.end } };
}

function parseTypeDecl(ts: TokenStream): Statement | null {
  const typeTok = ts.advance();

  const nameTok = ts.peek();
  if (nameTok.kind !== 'TYPE_NAME') {
    ts.report('S0017', nameTok.span);
    return null;
  }
  ts.advance();

  if (ts.expect('EQUALS', 'S0018') === null) return null;

  const variants: VariantDecl[] = [];
  if (ts.peek().kind === 'LBRACE') {
    const body = parseFields(ts);
    if (body === null) return null;
    variants.push({ tag: nameTok.value, tagSpan: nameTok.span, fields: body.fields, span: { start: nameTok.span.start, end: body.close.span.end } });
  } else {
    if (ts.peek().kind === 'PIPE') ts.advance();
    for (; ;) {
      const variant = parseVariantDecl(ts);
      if (variant === null) return null;
      variants.push(variant);
      if (ts.peek().kind !== 'PIPE') break;
      ts.advance();
    }
  }

  return {
    kind: 'typeDecl',
    name: nameTok.value,
    nameSpan: nameTok.span,
    variants,
    span: { start: typeTok.span.start, end: variants[variants.length - 1]!.span.end },
  };
}

function parseAssign(ts: TokenStream): Statement | null {
  const nameTok = ts.advance();
  ts.advance();

  const value = parseExpr(ts);
  if (value === null) {
    return null;
  }

  return {
    kind: 'assign',
    name: nameTok.value,
    nameSpan: nameTok.span,
    value,
    span: { start: nameTok.span.start, end: value.span.end },
  };
}

function parseVoid(ts: TokenStream): Statement | null {
  const voidTok = ts.advance();

  const expr = parseExpr(ts);
  if (expr === null) {
    return null;
  }

  return { kind: 'void', expr, span: { start: voidTok.span.start, end: expr.span.end } };
}

export function parseStmt(ts: TokenStream): Statement | null {
  if (ts.peek().kind === 'KW_IMPORT') {
    return parseImport(ts);
  }
  if (ts.peek().kind === 'KW_VOID') {
    return parseVoid(ts);
  }
  if (ts.peek().kind === 'KW_FIX') {
    return parseDecl(ts, 'fix');
  }
  if (ts.peek().kind === 'KW_MUT') {
    return parseDecl(ts, 'mut');
  }
  if (ts.peek().kind === 'KW_WHILE') {
    return parseWhile(ts);
  }
  if (ts.peek().kind === 'KW_FOR') {
    return parseFor(ts);
  }
  if (ts.peek().kind === 'KW_TYPE') {
    return parseTypeDecl(ts);
  }
  if (ts.peek().kind === 'SLOT' && ts.peekNext().kind === 'EQUALS') {
    return parseAssign(ts);
  }

  const expr = parseExpr(ts);
  if (expr === null) {
    return null;
  }
  return { kind: 'expr', expr, span: expr.span };
}

function parseImportName(ts: TokenStream): ImportName | null {
  const tok = ts.peek();
  if (tok.kind !== 'SLOT') {
    ts.report('S0007', tok.span);
    return null;
  }
  ts.advance();
  return { name: tok.value, span: tok.span };
}

function parseImport(ts: TokenStream): Statement | null {
  const importTok = ts.advance();

  let clause: ImportClause;
  if (ts.peek().kind === 'LBRACE') {
    const open = ts.advance();
    const parsed = ts.parseSeparated(() => parseImportName(ts), 'COMMA', 'RBRACE', 'S0002', false, open.span);
    if (parsed === null) return null;
    clause = { kind: 'named', names: parsed.items };
  } else if (ts.peek().kind === 'SLOT') {
    const nameTok = ts.advance();
    clause = { kind: 'namespace', binding: nameTok.value, bindingSpan: nameTok.span };
  } else {
    ts.report('S0039', ts.peek().span);
    return null;
  }

  if (ts.expect('KW_FROM', 'S0040') === null) return null;

  const spec = ts.peek();
  if (!isOneLineString(spec)) {
    ts.report('S0041', spec.span);
    return null;
  }
  ts.advance();

  return {
    kind: 'import',
    clause,
    module: spec.value,
    moduleSpan: spec.span,
    span: { start: importTok.span.start, end: spec.span.end },
  };
}

function isOneLineString(tok: Token): boolean {
  return tok.kind === 'STR_PART_END' && !tok.text.startsWith('"""');
}

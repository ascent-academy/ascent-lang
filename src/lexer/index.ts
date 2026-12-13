import type { ErrorCode } from '../errors/index.js';
import type { Marker } from '../errors/marker.js';
import type { ErrorToken, Position, Span, Token, ValidKind, ValidToken } from './token.js';
import { isDigit, isAlpha, isAlphaNum, isUnicodeLetter, isWhitespace } from './chars.js';
import { Cursor, END_OF_INPUT } from './cursor.js';
import { dedent } from './dedent.js';
import { ESCAPES } from './escapes.js';
import { resolveWord } from './keywords.js';
import { matchSymbol } from './symbols.js';
import { WRONG_QUOTES } from './quotes.js';

export interface LexResult {
  tokens: Token[];
  errorMarkers: Marker[];
}

type StringMode = { kind: 'string'; start: Position };
type MultilineChunk = { token: ValidToken; lineStarts: Position[] };
type MultilineMode = { kind: 'mstring'; start: Position; chunks: MultilineChunk[] };
type InterpMode = { kind: 'interp'; depth: number; start: Position };
type LexMode = StringMode | MultilineMode | InterpMode;

export class Lexer {
  private c: Cursor;
  private errorMarkers: Marker[] = [];
  private modeStack: LexMode[] = [];

  public constructor(src: string) {
    this.c = new Cursor(src);
  }

  public tokenize(): LexResult {
    const tokens: Token[] = [];
    while (true) {
      const token = this.nextToken();
      tokens.push(token);
      if (token.kind === 'EOF') {
        break;
      }
    }
    return { tokens, errorMarkers: this.errorMarkers };
  }

  private nextToken(): Token {
    const mode = this.modeStack.at(-1);
    if (mode?.kind === 'string') {
      return this.readStringChunk(mode);
    }
    if (mode?.kind === 'mstring') {
      return this.readMultilineChunk(mode);
    }
    if (mode !== undefined && this.atLineEnd() && this.inSingleLineString()) {
      return this.endHoleAtLineEnd(mode);
    }
    return this.readTrivia() ?? this.readCode(mode);
  }

  private readTrivia(): Token | null {
    const start = this.c.mark();
    if (this.c.matchByteOrderMark()) {
      return this.token('WHITESPACE', start);
    }
    if (isWhitespace(this.c.peek())) {
      this.consumeWhitespace();
      return this.token('WHITESPACE', start);
    }
    if (this.c.match('#[')) {
      return this.readBlockComment(start);
    }
    if (this.c.peek() === '#') {
      this.consumeWhile((ch) => ch !== '\n' && ch !== END_OF_INPUT);
      return this.token('LINE_COMMENT', start);
    }
    return null;
  }

  private readBlockComment(start: Position): Token {
    let depth = 1;
    while (!this.c.atEnd()) {
      if (this.c.match('#[')) {
        depth++;
      } else if (this.c.match(']#')) {
        depth--;
        if (depth === 0) {
          return this.token('BLOCK_COMMENT', start);
        }
      } else {
        this.c.advance();
      }
    }
    this.report('L0008', this.c.spanFrom(start));
    return this.token('BLOCK_COMMENT', start);
  }

  private readCode(hole: InterpMode | undefined): Token {
    if (this.c.atEnd()) {
      return this.readEof(hole);
    }
    const ch = this.c.peek();
    if (isDigit(ch)) {
      return this.readNumber();
    }
    if (isAlpha(ch) || isUnicodeLetter(ch)) {
      return this.readWord();
    }
    if (ch === '.' && isDigit(this.c.peek(1)) && !this.followsValue()) {
      return this.readLeadingDotNumber();
    }
    if (ch === '"') {
      return this.openString();
    }
    const close = WRONG_QUOTES.get(ch);
    if (close !== undefined) {
      return this.readWrongQuotes(close);
    }
    if (ch === '}' && hole?.depth === 0) {
      return this.closeHole();
    }
    return this.readSymbol(hole);
  }

  private readEof(hole: InterpMode | undefined): Token {
    if (hole !== undefined) {
      this.report('L0007', this.c.spanFrom(hole.start));
    }
    return this.token('EOF', this.c.mark());
  }

  private readNumber(): Token {
    const start = this.c.mark();
    this.consumeWhile(isDigit);

    let points = 0;
    while (this.c.peek() === '.' && isDigit(this.c.peek(1))) {
      this.c.advance();
      this.consumeWhile(isDigit);
      points++;
    }

    if (points > 1 || isAlpha(this.c.peek())) {
      this.consumeWhile(isAlphaNum);
      return this.error('L0002', start);
    }

    return this.token(points === 0 ? 'INT_LIT' : 'FLOAT_LIT', start);
  }

  private followsValue(): boolean {
    const before = this.c.peek(-1);
    return isAlphaNum(before) || before === ')' || before === ']' || before === '"';
  }

  private readLeadingDotNumber(): Token {
    const start = this.c.mark();
    this.c.advance();
    this.consumeWhile(isDigit);
    return this.error('L0003', start);
  }

  private readWord(): Token {
    const start = this.c.mark();
    this.consumeWhile((ch) => isAlphaNum(ch) || isUnicodeLetter(ch));
    const word = this.c.slice(start);
    if (![...word].every(isAlphaNum)) {
      return this.error('L0011', start);
    }
    return this.token(resolveWord(word), start);
  }

  private readSymbol(hole: InterpMode | undefined): Token {
    const start = this.c.mark();
    const kind = matchSymbol(this.c);
    if (kind === null) {
      this.consumeCodePoint();
      return this.error('L0001', start);
    }
    if (hole !== undefined && kind === 'LBRACE') {
      hole.depth++;
    }
    if (hole !== undefined && kind === 'RBRACE') {
      hole.depth--;
    }
    return this.token(kind, start);
  }

  private readWrongQuotes(close: string): Token {
    const start = this.c.mark();
    this.c.advance();
    if (this.isAheadOnLine(close)) {
      this.consumeWhile((ch) => ch !== close);
      this.c.advance();
    }
    return this.error('L0010', start);
  }

  private isAheadOnLine(target: string): boolean {
    for (let i = 0; this.c.peek(i) !== '\n' && this.c.peek(i) !== END_OF_INPUT; i++) {
      if (this.c.peek(i) === target) {
        return true;
      }
    }
    return false;
  }

  private openString(): Token {
    const start = this.c.mark();
    const multiline = this.c.peek(1) === '"' && this.c.peek(2) === '"';
    this.modeStack.push(multiline ? { kind: 'mstring', start, chunks: [] } : { kind: 'string', start });
    return this.nextToken();
  }

  private openChunk(frame: StringMode | MultilineMode, quotes: string): Position {
    const start = this.c.mark();
    this.c.match(start.offset === frame.start.offset ? quotes : '}');
    return start;
  }

  private readStringChunk(frame: StringMode): Token {
    const start = this.openChunk(frame, '"');
    let value = '';
    while (true) {
      if (this.atLineEnd()) {
        const hole = this.popSingleLineStrings();
        return this.error(hole === undefined ? 'L0004' : 'L0007', start, (hole ?? frame).start);
      }
      if (this.c.match('"')) {
        this.modeStack.pop();
        return this.token('STR_PART_END', start, value);
      }
      if (this.openHole()) {
        return this.token('STR_PART', start, value);
      }
      if (this.c.peek() === '\\') {
        const escaped = this.readEscape(frame);
        value += ESCAPES.get(escaped) ?? '\\' + escaped;
      } else {
        value += this.c.advance();
      }
    }
  }

  private readMultilineChunk(frame: MultilineMode): Token {
    const start = this.openChunk(frame, '"""');
    const lineStarts = [this.c.mark()];
    let value = '';
    while (true) {
      const ch = this.c.peek();
      if (ch === END_OF_INPUT) {
        this.modeStack.pop();
        return this.error('L0005', start, frame.start);
      }
      if (ch === '"' && this.c.peek(1) === '"' && this.c.peek(2) === '"') {
        const margin = this.c.mark().column - 1;
        this.c.match('"""');
        this.modeStack.pop();
        return this.finishMultiline(frame, { token: this.token('MSTR_PART_END', start, value), lineStarts }, margin);
      }
      if (this.openHole()) {
        const part = this.token('MSTR_PART', start, value);
        frame.chunks.push({ token: part, lineStarts });
        return part;
      }
      if (this.c.match('\r\n') || this.c.match('\n')) {
        value += '\n';
        lineStarts.push(this.c.mark());
      } else if (ch === '\\') {
        value += '\\' + this.readEscape(frame);
      } else {
        value += this.c.advance();
      }
    }
  }

  private finishMultiline(frame: MultilineMode, last: MultilineChunk, margin: number): ValidToken {
    const chunks = [...frame.chunks, last];
    const { texts, errors } = dedent(chunks.map(({ token, lineStarts }) => ({ raw: token.value, lineStarts })), margin);
    chunks.forEach(({ token }, i) => {
      token.value = texts[i] ?? token.value;
    });
    for (const error of errors) {
      this.report(error.code, error.span);
    }
    return last.token;
  }

  private readEscape(frame: StringMode | MultilineMode): string {
    const start = this.c.mark();
    this.c.advance();
    if (this.atLineEnd()) {
      if (frame.kind === 'mstring') {
        this.report('L0009', this.c.spanFrom(start));
      }
      return '';
    }
    const escaped = this.c.advance();
    if (!ESCAPES.has(escaped)) {
      this.report('L0009', this.c.spanFrom(start));
    }
    return escaped;
  }

  private atLineEnd(): boolean {
    return this.c.atEnd() || this.c.peek() === '\n' || (this.c.peek() === '\r' && this.c.peek(1) === '\n');
  }

  private openHole(): boolean {
    const start = this.c.mark();
    if (!this.c.match('${')) {
      return false;
    }
    this.modeStack.push({ kind: 'interp', depth: 0, start });
    return true;
  }

  private closeHole(): Token {
    this.modeStack.pop();
    return this.nextToken();
  }

  private endHoleAtLineEnd(hole: InterpMode): Token {
    this.popSingleLineStrings();
    this.report('L0007', this.c.spanFrom(hole.start));
    return this.nextToken();
  }

  private inSingleLineString(): boolean {
    const mode = this.modeStack.at(-1);
    const string = mode?.kind === 'interp' ? this.modeStack.at(-2) : mode;
    return string?.kind === 'string';
  }

  private popSingleLineStrings(): InterpMode | undefined {
    let innermostHole: InterpMode | undefined;
    while (this.inSingleLineString()) {
      const mode = this.modeStack.pop();
      if (mode?.kind === 'interp') {
        innermostHole ??= mode;
      }
    }
    return innermostHole;
  }

  private token(kind: ValidKind, start: Position, value = this.c.slice(start)): ValidToken {
    return { kind, value, text: this.c.slice(start), span: this.c.spanFrom(start) };
  }

  private report(code: ErrorCode, span: Span): void {
    this.errorMarkers.push({ code, span });
  }

  private error(code: ErrorCode, start: Position, markerStart = start): ErrorToken {
    this.report(code, this.c.spanFrom(markerStart));
    return { kind: 'ERROR', code, value: '', text: this.c.slice(start), span: this.c.spanFrom(start) };
  }

  private consumeWhile(pred: (ch: string) => boolean): void {
    while (pred(this.c.peek())) {
      this.c.advance();
    }
  }

  private consumeWhitespace(): void {
    const singleLine = this.inSingleLineString();
    while (isWhitespace(this.c.peek()) && !(singleLine && this.atLineEnd())) {
      this.c.advance();
    }
  }

  private consumeCodePoint(): void {
    const codePoint = (this.c.peek() + this.c.peek(1)).codePointAt(0) ?? 0;
    this.c.advance();
    if (codePoint > 0xffff) {
      this.c.advance();
    }
  }
}

import type { ErrorCode } from '../errors/index.js';
import type { Marker } from '../errors/marker.js';
import type { Position, Span } from '../span.js';
import type { ErrorToken, Token, ValidKind, ValidToken } from './token.js';
import { isDigit, isWordStart, isWordChar, isUnicodeLetter, isWhitespace } from './chars.js';
import { Cursor, END_OF_INPUT } from './cursor.js';
import { checkDelimiterLines, dedent } from './dedent.js';
import { ESCAPES } from './escapes.js';
import { resolveWord } from './keywords.js';
import { matchSymbol } from './symbols.js';
import { WRONG_QUOTES } from './quotes.js';

export interface LexResult {
  tokens: Token[];
  errorMarkers: Marker[];
}

export const tokenize = (src: string): LexResult => new Lexer(src).tokenize();

type StringMode = { kind: 'string'; start: Position };
type MultilineChunk = { token: ValidToken; lineStarts: Position[] };
type MultilineMode = { kind: 'mstring'; start: Position; chunks: MultilineChunk[] };
type InterpMode = { kind: 'interp'; depth: number; start: Position };
type LexMode = StringMode | MultilineMode | InterpMode;
type AbandonedHole = { string: StringMode; depth: number; context: LexMode | undefined };

class Lexer {
  private cursor: Cursor;
  private errorMarkers: Marker[] = [];
  private modeStack: LexMode[] = [];
  private abandonedHole: AbandonedHole | undefined;

  public constructor(src: string) {
    this.cursor = new Cursor(src);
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
    const start = this.cursor.mark();
    if (this.cursor.matchByteOrderMark()) {
      return this.token('WHITESPACE', start);
    }
    if (isWhitespace(this.cursor.peek())) {
      this.consumeWhitespace();
      return this.token('WHITESPACE', start);
    }
    if (this.cursor.match('#[')) {
      return this.readBlockComment(start);
    }
    if (this.cursor.peek() === '#') {
      this.consumeWhile((ch) => ch !== '\n' && ch !== END_OF_INPUT);
      return this.token('LINE_COMMENT', start);
    }
    return null;
  }

  private readBlockComment(start: Position): Token {
    let depth = 1;
    while (!this.cursor.atEnd()) {
      if (this.cursor.match('#[')) {
        depth++;
      } else if (this.cursor.match(']#')) {
        depth--;
        if (depth === 0) {
          return this.token('BLOCK_COMMENT', start);
        }
      } else {
        this.cursor.advance();
      }
    }
    this.report('L0008', this.cursor.spanFrom(start));
    return this.token('BLOCK_COMMENT', start);
  }

  private readCode(hole: InterpMode | undefined): Token {
    if (this.cursor.atEnd()) {
      return this.readEof(hole);
    }
    const ch = this.cursor.peek();
    if (isDigit(ch)) {
      return this.readNumber();
    }
    if (isWordStart(ch) || isUnicodeLetter(ch)) {
      return this.readWord();
    }
    if (ch === '.' && isDigit(this.cursor.peek(1)) && !this.followsValue()) {
      return this.readLeadingDotNumber();
    }
    if (ch === '"') {
      return this.openString();
    }
    const close = WRONG_QUOTES.get(ch);
    if (close !== undefined) {
      return this.readWrongQuotes(close);
    }
    const abandoned = this.abandonedHoleHere();
    if (ch === '}' && abandoned?.depth === 0) {
      return this.closeAbandonedHole(abandoned.string);
    }
    if (ch === '}' && abandoned === undefined && hole?.depth === 0) {
      return this.closeHole();
    }
    return this.readSymbol(abandoned ?? hole);
  }

  private readEof(hole: InterpMode | undefined): Token {
    if (hole !== undefined) {
      this.report('L0007', this.cursor.spanFrom(hole.start));
    }
    return this.token('EOF', this.cursor.mark());
  }

  private readNumber(): Token {
    const start = this.cursor.mark();
    this.consumeWhile(isDigit);

    let points = 0;
    while (this.cursor.peek() === '.' && isDigit(this.cursor.peek(1))) {
      this.cursor.advance();
      this.consumeWhile(isDigit);
      points++;
    }

    if (points > 1 || isWordStart(this.cursor.peek())) {
      this.consumeWhile(isWordChar);
      return this.error('L0002', start);
    }

    return this.token(points === 0 ? 'INT_LIT' : 'FLOAT_LIT', start);
  }

  private followsValue(): boolean {
    const before = this.cursor.peek(-1);
    return isWordChar(before) || before === ')' || before === ']' || before === '"';
  }

  private readLeadingDotNumber(): Token {
    const start = this.cursor.mark();
    this.cursor.advance();
    this.consumeWhile(isDigit);
    return this.error('L0003', start);
  }

  private readWord(): Token {
    const start = this.cursor.mark();
    this.consumeWhile((ch) => isWordChar(ch) || isUnicodeLetter(ch));
    const word = this.cursor.slice(start);
    if (![...word].every(isWordChar)) {
      return this.error('L0011', start);
    }
    return this.token(resolveWord(word), start);
  }

  private readSymbol(braces: { depth: number } | undefined): Token {
    const start = this.cursor.mark();
    const kind = matchSymbol(this.cursor);
    if (kind === null) {
      this.consumeCodePoint();
      return this.error('L0001', start);
    }
    if (braces !== undefined && kind === 'LBRACE') {
      braces.depth++;
    }
    if (braces !== undefined && kind === 'RBRACE') {
      braces.depth--;
    }
    return this.token(kind, start);
  }

  private readWrongQuotes(close: string): Token {
    const start = this.cursor.mark();
    this.cursor.advance();
    if (this.isAheadOnLine(close)) {
      this.consumeWhile((ch) => ch !== close);
      this.cursor.advance();
    }
    return this.error('L0010', start);
  }

  private isAheadOnLine(target: string): boolean {
    for (let i = 0; this.cursor.peek(i) !== '\n' && this.cursor.peek(i) !== END_OF_INPUT; i++) {
      if (this.cursor.peek(i) === target) {
        return true;
      }
    }
    return false;
  }

  private openString(): Token {
    const start = this.cursor.mark();
    const multiline = this.cursor.peek(1) === '"' && this.cursor.peek(2) === '"';
    this.modeStack.push(multiline ? { kind: 'mstring', start, chunks: [] } : { kind: 'string', start });
    return this.nextToken();
  }

  private openChunk(frame: StringMode | MultilineMode, quotes: string): Position {
    const start = this.cursor.mark();
    this.cursor.match(start.offset === frame.start.offset ? quotes : '}');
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
      if (this.cursor.match('"')) {
        this.modeStack.pop();
        return this.token('STR_PART_END', start, value);
      }
      if (this.openHole()) {
        return this.token('STR_PART', start, value);
      }
      if (this.cursor.peek() === '\\') {
        const escaped = this.readEscape(frame);
        value += ESCAPES.get(escaped) ?? '\\' + escaped;
      } else {
        value += this.cursor.advance();
      }
    }
  }

  private readMultilineChunk(frame: MultilineMode): Token {
    const start = this.openChunk(frame, '"""');
    const lineStarts = [this.cursor.mark()];
    let value = '';
    while (true) {
      const ch = this.cursor.peek();
      if (ch === END_OF_INPUT) {
        this.modeStack.pop();
        return this.error('L0005', start, frame.start);
      }
      if (this.cursor.match('"""')) {
        this.modeStack.pop();
        return this.finishMultiline(frame, { token: this.token('MSTR_PART_END', start, value), lineStarts });
      }
      if (this.openHole()) {
        const part = this.token('MSTR_PART', start, value);
        frame.chunks.push({ token: part, lineStarts });
        return part;
      }
      if (this.cursor.match('\r\n') || this.cursor.match('\n')) {
        value += '\n';
        lineStarts.push(this.cursor.mark());
      } else if (ch === '\\') {
        value += '\\' + this.readEscape(frame);
      } else {
        value += this.cursor.advance();
      }
    }
  }

  private finishMultiline(frame: MultilineMode, last: MultilineChunk): ValidToken {
    const chunks = [...frame.chunks, last];
    const { texts, errors } = dedent(chunks.map(({ token, lineStarts }) => ({ raw: token.value, lineStarts })));
    chunks.forEach(({ token }, i) => {
      token.value = texts[i] ?? token.value;
    });
    const source = this.cursor.slice(frame.start);
    for (const error of [...checkDelimiterLines(source, this.cursor.spanFrom(frame.start)), ...errors]) {
      this.report(error.code, error.span);
    }
    return last.token;
  }

  private readEscape(frame: StringMode | MultilineMode): string {
    const start = this.cursor.mark();
    this.cursor.advance();
    if (this.atLineEnd()) {
      if (frame.kind === 'mstring') {
        this.report('L0009', this.cursor.spanFrom(start));
      }
      return '';
    }
    const escaped = this.cursor.advance();
    if (!ESCAPES.has(escaped)) {
      this.report('L0009', this.cursor.spanFrom(start));
    }
    return escaped;
  }

  private atLineEnd(): boolean {
    return this.cursor.atEnd() || this.cursor.peek() === '\n' || (this.cursor.peek() === '\r' && this.cursor.peek(1) === '\n');
  }

  private openHole(): boolean {
    const start = this.cursor.mark();
    if (!this.cursor.match('${')) {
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
    const string = this.modeStack.at(-2);
    this.popSingleLineStrings();
    if (string?.kind === 'string') {
      this.abandonedHole = { string, depth: hole.depth, context: this.modeStack.at(-1) };
    }
    this.report('L0007', this.cursor.spanFrom(hole.start));
    return this.nextToken();
  }

  private abandonedHoleHere(): AbandonedHole | undefined {
    const abandoned = this.abandonedHole;
    return abandoned !== undefined && abandoned.context === this.modeStack.at(-1) ? abandoned : undefined;
  }

  private closeAbandonedHole(string: StringMode): Token {
    this.abandonedHole = undefined;
    if (!this.isAheadOnLine('"')) {
      return this.readSymbol(undefined);
    }
    this.modeStack.push(string);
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

  private token(kind: ValidKind, start: Position, value = this.cursor.slice(start)): ValidToken {
    return { kind, value, text: this.cursor.slice(start), span: this.cursor.spanFrom(start) };
  }

  private report(code: ErrorCode, span: Span): void {
    this.errorMarkers.push({ code, span });
  }

  private error(code: ErrorCode, start: Position, markerStart = start): ErrorToken {
    this.report(code, this.cursor.spanFrom(markerStart));
    return { kind: 'ERROR', code, value: '', text: this.cursor.slice(start), span: this.cursor.spanFrom(start) };
  }

  private consumeWhile(pred: (ch: string) => boolean): void {
    while (pred(this.cursor.peek())) {
      this.cursor.advance();
    }
  }

  private consumeWhitespace(): void {
    const singleLine = this.inSingleLineString();
    while (isWhitespace(this.cursor.peek()) && !(singleLine && this.atLineEnd())) {
      this.cursor.advance();
    }
  }

  private consumeCodePoint(): void {
    const codePoint = (this.cursor.peek() + this.cursor.peek(1)).codePointAt(0) ?? 0;
    this.cursor.advance();
    if (codePoint > 0xffff) {
      this.cursor.advance();
    }
  }
}

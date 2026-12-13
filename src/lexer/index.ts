import type { ErrorCode } from '../errors/index.js';
import type { Marker } from '../errors/marker.js';
import type { Position, Span, Token, TokenKind } from './token.js';
import { isDigit, isAlpha, isAlphaNum, isWhitespace } from './chars.js';
import { Cursor, END_OF_INPUT } from './cursor.js';
import { ESCAPES } from './escapes.js';
import { resolveWord } from './keywords.js';
import { matchSymbol } from './symbols.js';

export interface LexResult {
  tokens: Token[];
  errorMarkers: Marker[];
}

type RawToken = Omit<Token, 'text'>;

type StringMode = { kind: 'string'; start: Position };
type MultilineMode = { kind: 'mstring'; start: Position };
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
    let prevEnd = 0;
    while (true) {
      const raw = this.nextToken();
      const end = raw.span.end.offset;
      tokens.push({ ...raw, text: this.c.sliceRange(prevEnd, end) });
      prevEnd = end;
      if (raw.kind === 'EOF') {
        break;
      }
    }
    return { tokens, errorMarkers: this.errorMarkers };
  }

  private nextToken(): RawToken {
    const mode = this.modeStack.at(-1);
    if (mode?.kind === 'string') {
      return this.readStringChunk(mode);
    }
    if (mode?.kind === 'mstring') {
      return this.readMultilineChunk(mode);
    }
    return this.readTrivia() ?? this.readCode(mode);
  }

  private readTrivia(): RawToken | null {
    const start = this.c.mark();
    if (isWhitespace(this.c.peek())) {
      this.consumeWhile(isWhitespace);
      return this.token('WHITESPACE', start);
    }
    if (this.c.match('#[')) {
      this.skipBlockComment(start);
      return this.token('BLOCK_COMMENT', start);
    }
    if (this.c.peek() === '#') {
      this.consumeWhile((ch) => ch !== '\n' && ch !== END_OF_INPUT);
      return this.token('LINE_COMMENT', start);
    }
    return null;
  }

  private skipBlockComment(start: Position): void {
    let depth = 1;
    while (!this.c.atEnd()) {
      if (this.c.match('#[')) {
        depth++;
      } else if (this.c.match(']#')) {
        depth--;
        if (depth === 0) {
          return;
        }
      } else {
        this.c.advance();
      }
    }
    this.report('L0008', this.c.spanFrom(start));
  }

  private readCode(hole: InterpMode | undefined): RawToken {
    if (this.c.atEnd()) {
      return this.readEof(hole);
    }
    const ch = this.c.peek();
    if (isDigit(ch)) {
      return this.readNumber();
    }
    if (isAlpha(ch)) {
      return this.readWord();
    }
    if (ch === '.' && isDigit(this.c.peek(1))) {
      return this.readLeadingDotNumber();
    }
    if (ch === '"') {
      return this.openString();
    }
    if (ch === '}' && hole?.depth === 0) {
      return this.closeHole();
    }
    return this.readSymbol(hole);
  }

  private readEof(hole: InterpMode | undefined): RawToken {
    if (hole !== undefined) {
      this.report('L0007', this.c.spanFrom(hole.start));
      this.modeStack = [];
    }
    return this.token('EOF', this.c.mark());
  }

  private readNumber(): RawToken {
    const start = this.c.mark();
    this.consumeWhile(isDigit);

    let kind: TokenKind = 'INT_LIT';
    if (this.c.peek() === '.' && isDigit(this.c.peek(1))) {
      this.c.advance();
      this.consumeWhile(isDigit);
      kind = 'FLOAT_LIT';
    }

    if (isAlpha(this.c.peek())) {
      this.consumeWhile(isAlphaNum);
      return this.error('L0002', start);
    }

    return this.token(kind, start);
  }

  private readLeadingDotNumber(): RawToken {
    const start = this.c.mark();
    this.c.advance();
    this.consumeWhile(isDigit);
    return this.error('L0003', start);
  }

  private readWord(): RawToken {
    const start = this.c.mark();
    this.consumeWhile(isAlphaNum);
    return this.token(resolveWord(this.c.slice(start)), start);
  }

  private readSymbol(hole: InterpMode | undefined): RawToken {
    const start = this.c.mark();
    const kind = matchSymbol(this.c);
    if (kind === null) {
      this.c.advance();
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

  private openString(): RawToken {
    const multiline = this.c.peek(1) === '"' && this.c.peek(2) === '"';
    this.modeStack.push({ kind: multiline ? 'mstring' : 'string', start: this.c.mark() });
    return this.nextToken();
  }

  private openChunk(frame: StringMode | MultilineMode, quotes: string): Position {
    const start = this.c.mark();
    this.c.match(start.offset === frame.start.offset ? quotes : '}');
    return start;
  }

  private readStringChunk(frame: StringMode): RawToken {
    const start = this.openChunk(frame, '"');
    let value = '';
    while (true) {
      const ch = this.c.peek();
      if (ch === END_OF_INPUT || ch === '\n') {
        this.modeStack.pop();
        return this.error('L0004', start, frame.start);
      }
      if (this.c.match('"')) {
        this.modeStack.pop();
        return { kind: 'STR_PART_END', value, span: this.c.spanFrom(start) };
      }
      if (this.openHole()) {
        return { kind: 'STR_PART', value, span: this.c.spanFrom(start) };
      }
      if (ch === '\\') {
        this.c.advance();
        const escaped = ESCAPES.get(this.c.advance());
        if (escaped === undefined) {
          this.modeStack.pop();
          return this.error('L0001', start);
        }
        value += escaped;
      } else {
        value += this.c.advance();
      }
    }
  }

  private readMultilineChunk(frame: MultilineMode): RawToken {
    const start = this.openChunk(frame, '"""');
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
        return { kind: 'MSTR_PART_END', value, span: this.c.spanFrom(start), dedentMargin: margin };
      }
      if (this.openHole()) {
        return { kind: 'MSTR_PART', value, span: this.c.spanFrom(start) };
      }
      value += this.c.advance();
      if (ch === '\\') {
        value += this.c.advance();
      }
    }
  }

  private openHole(): boolean {
    const start = this.c.mark();
    if (!this.c.match('${')) {
      return false;
    }
    this.modeStack.push({ kind: 'interp', depth: 0, start });
    return true;
  }

  private closeHole(): RawToken {
    this.modeStack.pop();
    return this.nextToken();
  }

  private token(kind: TokenKind, start: Position): RawToken {
    return { kind, value: this.c.slice(start), span: this.c.spanFrom(start) };
  }

  private report(code: ErrorCode, span: Span): void {
    this.errorMarkers.push({ code, span });
  }

  private error(code: ErrorCode, start: Position, markerStart = start): RawToken {
    this.report(code, this.c.spanFrom(markerStart));
    return { kind: 'ERROR', value: '', span: this.c.spanFrom(start) };
  }

  private consumeWhile(pred: (ch: string) => boolean): void {
    while (pred(this.c.peek())) {
      this.c.advance();
    }
  }
}

import type { Marker } from '../errors/marker.js';
import type { Position, Span, Token, TokenKind } from './token.js';
import { isDigit, isAlpha, isAlphaNum, isWhitespace } from './chars.js';
import { Cursor } from './cursor.js';
import { ESCAPES } from './escapes.js';
import { resolveWord } from './keywords.js';
import { matchSymbol } from './symbols.js';

export interface LexResult {
  tokens: Token[];
  errorMarkers: Marker[];
}

// tokenize() fills in `text` for every token in one place, so the stream is
// lossless by construction.
type RawToken = Omit<Token, 'text'>;

// 'string'/'mstring' scan "..."/"""...""" text; 'interp' scans a '${ }' hole.
// Frames stack, so a hole may contain a string that interpolates again.
// 'interp.depth' counts braces opened inside the hole: only the '}' at depth 0
// closes it.
type InterpMode = { kind: 'interp'; depth: number; start: Position };
type LexMode =
  | { kind: 'string' }
  | { kind: 'mstring'; start: Position }
  | InterpMode;

export class Lexer {
  private c: Cursor;
  private errorMarkers: Marker[] = [];
  private modeStack: LexMode[] = [];

  public constructor(src: string) {
    this.c = new Cursor(src);
  }

  public tokenize(): LexResult {
    const tokens: Token[] = [];
    // `text` starts where the previous token ended, not at this token's span:
    // an error's span may reach back to an earlier opener, but the slices
    // still tile the source exactly.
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
    // Inside string text, whitespace and '#' are content, not trivia.
    if (mode?.kind === 'string') {
      return this.readStringChunk();
    }
    if (mode?.kind === 'mstring') {
      return this.readMultilineChunk();
    }
    return this.readTrivia() ?? this.readCode(mode);
  }

  // Trivia is emitted, not skipped, to keep the stream lossless; TokenStream
  // drops it before parsing.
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
      this.consumeWhile((ch) => ch !== '\n' && ch !== '\0');
      return this.token('LINE_COMMENT', start);
    }
    return null;
  }

  // '#[ ... ]#' comments nest.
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
    this.error('L0008', this.c.spanFrom(start));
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
    if (hole === undefined) {
      return this.token('EOF', this.c.mark());
    }
    // An unclosed '${' hole. Clear the whole stack: outer frames would only
    // repeat the same EOF error.
    const span = this.c.spanFrom(hole.start);
    this.modeStack = [];
    return this.error('L0007', span);
  }

  private readNumber(): RawToken {
    const start = this.c.mark();
    this.consumeWhile(isDigit);

    // A '.' is a decimal point only before a digit, so '3.abs()' and '0..n' lex.
    let kind: TokenKind = 'INT_LIT';
    if (this.c.peek() === '.' && isDigit(this.c.peek(1))) {
      this.c.advance();
      this.consumeWhile(isDigit);
      kind = 'FLOAT_LIT';
    }

    // '123abc' is one malformed token, not a number followed by a name.
    if (isAlpha(this.c.peek())) {
      this.consumeWhile(isAlphaNum);
      return this.error('L0002', this.c.spanFrom(start));
    }

    return this.token(kind, start);
  }

  // '.5' gets its own error, L0003, whose '0.5' fix is unambiguous.
  private readLeadingDotNumber(): RawToken {
    const start = this.c.mark();
    this.c.advance();
    this.consumeWhile(isDigit);
    return this.error('L0003', this.c.spanFrom(start));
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
      return this.error('L0001', this.c.spanFrom(start));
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
    const start = this.c.mark();
    if (this.c.match('"""')) {
      this.modeStack.push({ kind: 'mstring', start });
      return this.readMultilineChunk();
    }
    this.c.advance();
    this.modeStack.push({ kind: 'string' });
    return this.readStringChunk(start);
  }

  // The first chunk passes `startOverride` so its span covers the opening '"'.
  private readStringChunk(startOverride?: Position): RawToken {
    const start = startOverride ?? this.c.mark();
    let value = '';
    while (true) {
      const ch = this.c.peek();
      if (ch === '\0' || ch === '\n') {
        this.modeStack.pop();
        return this.error('L0004', this.c.spanFrom(start));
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
          return this.error('L0001', this.c.spanFrom(start));
        }
        value += escaped;
      } else {
        value += this.c.advance();
      }
    }
  }

  // Escapes are copied through raw, as '\' + char pairs: src/parser/dedent.ts
  // resolves them after stripping the margin, so it can tell a source newline
  // from a '\n' escape.
  private readMultilineChunk(): RawToken {
    const start = this.c.mark();
    let value = '';
    while (true) {
      const ch = this.c.peek();
      if (ch === '\0') {
        const top = this.modeStack.at(-1);
        const openStart = top?.kind === 'mstring' ? top.start : start;
        this.modeStack.pop();
        return this.error('L0005', this.c.spanFrom(openStart));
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

  // The '}' closing a hole emits no token: it is swallowed like a closing '"',
  // and scanning resumes in the enclosing string.
  private closeHole(): RawToken {
    this.c.advance();
    this.modeStack.pop();
    return this.nextToken();
  }

  private token(kind: TokenKind, start: Position): RawToken {
    return { kind, value: this.c.slice(start), span: this.c.spanFrom(start) };
  }

  private error(code: string, span: Span): RawToken {
    this.errorMarkers.push({ code, span });
    return { kind: 'ERROR', value: '', span };
  }

  private consumeWhile(pred: (ch: string) => boolean): void {
    while (pred(this.c.peek())) {
      this.c.advance();
    }
  }
}

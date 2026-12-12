import type { Position, Span } from './token.js';
import type { Marker } from '../errors/marker.js';
import type { Token, TokenKind } from './token.js';
import { isDigit, isAlpha, isAlphaNum, isWhitespace } from './chars.js';
import { Cursor } from './cursor.js';
import { resolveWord } from './keywords.js';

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
type LexMode =
  | { kind: 'string' }
  | { kind: 'mstring'; start: Position }
  | { kind: 'interp'; depth: number; start: Position };

export class Lexer {
  private c: Cursor;
  private errorMarkers: Marker[] = [];
  private modeStack: LexMode[] = [];

  public constructor(src: string) {
    this.c = new Cursor(src);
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

  private skipWhitespace(): void {
    this.consumeWhile(isWhitespace);
  }

  private skipLineComment(): void {
    this.consumeWhile((ch) => ch !== '\n' && ch !== '\0');
  }

  // '#[ ... ]#' comments nest.
  private skipBlockComment(start: Position): void {
    let depth = 1;
    while (!this.c.atEnd()) {
      if (this.c.match('#[')) {
        depth++;
      } else if (this.c.match(']#')) {
        depth--;
        if (depth === 0) return;
      } else {
        this.c.advance();
      }
    }
    this.error('L0008', this.c.spanFrom(start));
  }

  // Trivia is emitted, not skipped, to keep the stream lossless; TokenStream
  // drops it before parsing.
  private readTrivia(): RawToken | null {
    const start = this.c.mark();
    if (isWhitespace(this.c.peek())) {
      this.skipWhitespace();
      return this.token('WHITESPACE', start);
    }
    if (this.c.peek() === '#') {
      if (this.c.peek(1) === '[') {
        this.c.match('#[');
        this.skipBlockComment(start);
        return this.token('BLOCK_COMMENT', start);
      }
      this.skipLineComment();
      return this.token('LINE_COMMENT', start);
    }
    return null;
  }

  private readWord(): RawToken {
    const start = this.c.mark();
    this.consumeWhile(isAlphaNum);
    const kind = resolveWord(this.c.slice(start));
    return kind !== null ? this.token(kind, start) : this.error('L0001', this.c.spanFrom(start));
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
      if (ch === '"') {
        this.c.advance();
        this.modeStack.pop();
        return { kind: 'STR_PART_END', value, span: this.c.spanFrom(start) };
      }
      if (ch === '$' && this.c.peek(1) === '{') {
        const interpStart = this.c.mark();
        this.c.match('${');
        this.modeStack.push({ kind: 'interp', depth: 0, start: interpStart });
        return { kind: 'STR_PART', value, span: this.c.spanFrom(start) };
      }
      if (ch === '\\') {
        this.c.advance();
        const esc = this.c.peek();
        this.c.advance();
        switch (esc) {
          case 'n': value += '\n'; break;
          case 't': value += '\t'; break;
          case 'r': value += '\r'; break;
          case '"': value += '"'; break;
          case '\\': value += '\\'; break;
          // '\${' is a literal '${', not a hole (design.md §4).
          case '$': value += '$'; break;
          default:
            this.modeStack.pop();
            return this.error('L0001', this.c.spanFrom(start));
        }
      } else {
        value += ch;
        this.c.advance();
      }
    }
  }

  // Escapes are copied through raw: src/parser/dedent.ts resolves them after
  // stripping the margin, so it can tell a source newline from a '\n' escape.
  private readMultilineChunk(): RawToken {
    const start = this.c.mark();
    let value = '';
    while (true) {
      const ch = this.c.peek();
      if (ch === '\0') {
        const top = this.modeStack[this.modeStack.length - 1];
        const openStart = top !== undefined && top.kind === 'mstring' ? top.start : start;
        this.modeStack.pop();
        return this.error('L0005', this.c.spanFrom(openStart));
      }
      if (ch === '"' && this.c.peek(1) === '"' && this.c.peek(2) === '"') {
        const margin = this.c.mark().column - 1;
        this.c.match('"""');
        this.modeStack.pop();
        return { kind: 'MSTR_PART_END', value, span: this.c.spanFrom(start), dedentMargin: margin };
      }
      if (ch === '$' && this.c.peek(1) === '{') {
        const interpStart = this.c.mark();
        this.c.match('${');
        this.modeStack.push({ kind: 'interp', depth: 0, start: interpStart });
        return { kind: 'MSTR_PART', value, span: this.c.spanFrom(start) };
      }
      if (ch === '\\') {
        value += ch;
        this.c.advance();
        value += this.c.peek();
        this.c.advance();
      } else {
        value += ch;
        this.c.advance();
      }
    }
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

  private nextToken(): RawToken {
    while (true) {
      // Inside string text, whitespace and '#' are content, not trivia.
      const top = this.modeStack[this.modeStack.length - 1];
      if (top !== undefined && top.kind === 'string') {
        return this.readStringChunk();
      }
      if (top !== undefined && top.kind === 'mstring') {
        return this.readMultilineChunk();
      }

      const trivia = this.readTrivia();
      if (trivia !== null) {
        return trivia;
      }

      if (this.c.atEnd()) {
        // An unclosed '${' hole. Clear the whole stack: outer frames would only
        // repeat the same EOF error.
        if (top !== undefined) {
          const span = this.c.spanFrom(top.start);
          this.modeStack = [];
          return this.error('L0007', span);
        }
        const start = this.c.mark();
        return this.token('EOF', start);
      }

      const ch = this.c.peek();

      if (isDigit(ch)) {
        return this.readNumber();
      }
      if (isAlpha(ch)) {
        return this.readWord();
      }

      // '.5' gets its own error, L0003, whose '0.5' fix is unambiguous.
      if (ch === '.' && isDigit(this.c.peek(1))) {
        const start = this.c.mark();
        this.c.advance();
        this.consumeWhile(isDigit);
        return this.error('L0003', this.c.spanFrom(start));
      }

      const start = this.c.mark();
      this.c.advance();

      switch (ch) {
        case '+': return this.token('PLUS', start);
        case '-':
          // '->' leads a 'match' arm's result.
          if (this.c.match('>')) return this.token('ARROW', start);
          return this.token('MINUS', start);
        case '*':
          if (this.c.match('*')) return this.token('STAR_STAR', start);
          return this.token('STAR', start);
        case '/': return this.token('SLASH', start);
        case '=':
          if (this.c.match('=')) return this.token('EQ_EQ', start);
          // '=>' leads a single-expression function body.
          if (this.c.match('>')) return this.token('FAT_ARROW', start);
          return this.token('EQUALS', start);
        case '!':
          // '!' marks an async call 'f!(id)' (§2/§8); negation is 'not' (§5).
          if (this.c.match('=')) return this.token('BANG_EQ', start);
          return this.token('BANG', start);
        case '<':
          if (this.c.match('=')) return this.token('LT_EQ', start);
          return this.token('LT', start);
        case '>':
          if (this.c.match('=')) return this.token('GT_EQ', start);
          return this.token('GT', start);
        case '"':
          if (this.c.match('""')) {
            this.modeStack.push({ kind: 'mstring', start });
            return this.readMultilineChunk();
          }
          this.modeStack.push({ kind: 'string' });
          return this.readStringChunk(start);
        case '.':
          if (this.c.match('.')) return this.token('DOTDOT', start);
          return this.token('DOT', start);
        case ':': return this.token('COLON', start);
        case ',': return this.token('COMMA', start);
        case ';': return this.token('SEMICOLON', start);
        case '(': return this.token('LPAREN', start);
        case ')': return this.token('RPAREN', start);
        case '{': {
          const cur = this.modeStack[this.modeStack.length - 1];
          if (cur !== undefined && cur.kind === 'interp') cur.depth++;
          return this.token('LBRACE', start);
        }
        case '}': {
          const cur = this.modeStack[this.modeStack.length - 1];
          if (cur !== undefined && cur.kind === 'interp') {
            if (cur.depth > 0) {
              cur.depth--;
              return this.token('RBRACE', start);
            }
            // This '}' closes the hole: swallow it and loop back into the string.
            this.modeStack.pop();
            continue;
          }
          return this.token('RBRACE', start);
        }
        case '[': return this.token('LBRACKET', start);
        case ']': return this.token('RBRACKET', start);
        case '?':
          // '??' is the Optional default (§9); '?' the Optional type suffix (§4).
          if (this.c.match('?')) return this.token('QUESTION_QUESTION', start);
          return this.token('QUESTION', start);
        case '|': return this.token('PIPE', start);
        default: return this.error('L0001', this.c.spanFrom(start));
      }
    }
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
}

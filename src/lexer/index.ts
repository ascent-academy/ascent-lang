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

// Tokens are assembled without their `text` (the raw source slice); tokenize()
// fills that in for every token from one place, which is what makes the stream
// lossless by construction rather than by each producer remembering to carry
// the right raw span (see tokenize).
type RawToken = Omit<Token, 'text'>;

// A 'string' frame is active while scanning the text of a "..." literal, and
// 'mstring' the same for a """..."""  one; an 'interp' frame is active while
// scanning the expression inside a '${ }' hole. All three stack, so a hole
// may itself contain a string (which may itself interpolate) — nesting is
// just deeper frames, not a special case. 'interp.depth' counts '{'/'}'
// opened *inside* the hole (an 'if' body, a block, …) so the '}' that
// actually closes the hole is the one seen at depth 0, never a nested one.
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

  // '#[ ... ]#' nests: an inner '#[' bumps the depth, and only the ']#' that
  // brings it back to 0 closes the comment.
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

  // Scans one run of trivia — whitespace, a line comment, or a block comment —
  // and returns it as its own token, or null when the cursor isn't on trivia.
  // Emitting trivia (rather than silently skipping it, as the lexer once did)
  // is what keeps the stream lossless; TokenStream drops these again before the
  // parser runs. One call yields at most one run, so nextToken()'s loop peels
  // trivia off a piece at a time until a significant token is reached.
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

  // Scans one chunk of string text: from just after the opening '"' (or just
  // after a hole's swallowed closing '}') up to whichever comes first — the
  // closing '"' (the string ends here, STR_PART_END), an unescaped '${' (a
  // hole starts — pushes an 'interp' frame so nextToken() resumes ordinary
  // tokenization, STR_PART), or EOF/newline (unterminated, L0004, same as a
  // plain string). `startOverride` lets the very first chunk's span begin at
  // the opening '"' — matching the old STR_LIT span exactly — while later
  // chunks (resumed after a hole) start fresh at the current position.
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
        this.c.advance(); // consume closing '"'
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
        this.c.advance(); // consume '\'
        const esc = this.c.peek();
        this.c.advance(); // consume escape char
        switch (esc) {
          case 'n': value += '\n'; break;
          case 't': value += '\t'; break;
          case 'r': value += '\r'; break;
          case '"': value += '"'; break;
          case '\\': value += '\\'; break;
          // '\$' escapes a literal '${' — without it the '$' would combine
          // with a following '{' to start a hole (design.md §4).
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

  // Scans one chunk of a multiline """..."""  string's *raw* text. Unlike
  // readStringChunk, it does NOT resolve escapes — a '\' plus the next
  // character is copied through undecoded — and a real newline is ordinary
  // content, not a stop condition (multiline text is expected to span
  // lines). Escape resolution and margin dedent both happen later, as a
  // pure pass over the collected raw chunks (src/parser/dedent.ts):
  // deferring escape resolution is what lets that pass tell a real source
  // newline apart from one produced by resolving a '\n' escape, using
  // nothing more than plain string operations — this scanner just needs to
  // still recognise an escaped quote/dollar well enough not to mistake it
  // for the closing '"""' or a hole.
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

    // Float: only consume the dot when a digit follows — this keeps '3.method()'
    // valid in later sections where '.' is the member-access operator.
    let kind: TokenKind = 'INT_LIT';
    if (this.c.peek() === '.' && isDigit(this.c.peek(1))) {
      this.c.advance(); // '.'
      this.consumeWhile(isDigit);
      kind = 'FLOAT_LIT';
    }

    // A number may not be glued to a letter: 123abc / 1.5x are one malformed
    // token, not a number followed by a name.
    if (isAlpha(this.c.peek())) {
      this.consumeWhile(isAlphaNum);
      return this.error('L0002', this.c.spanFrom(start));
    }

    return this.token(kind, start);
  }

  private nextToken(): RawToken {
    // Looping rather than recursing to resume string-chunk scanning after a
    // '}' closes a hole (see the '}' case below) — that path has no token of
    // its own to emit, just more source to re-dispatch on.
    while (true) {
      // While a 'string' frame is on top, we're mid-way through a "..." literal's
      // text — scan its next chunk instead of running the ordinary dispatch
      // below (which would wrongly treat whitespace/comments as trivia).
      const top = this.modeStack[this.modeStack.length - 1];
      if (top !== undefined && top.kind === 'string') {
        return this.readStringChunk();
      }
      if (top !== undefined && top.kind === 'mstring') {
        return this.readMultilineChunk();
      }

      // Trivia is emitted, one run per call, so nextToken() peels it off until a
      // significant token (or EOF) is reached — the outer tokenize() loop drives
      // the repetition.
      const trivia = this.readTrivia();
      if (trivia !== null) {
        return trivia;
      }

      if (this.c.atEnd()) {
        // top, if present here, must be an 'interp' frame (a 'string' frame
        // would have returned above) whose '${' was never closed. Clear the
        // whole stack rather than popping just this frame: at true EOF there's
        // no more source left to legitimately re-tokenize, so any other frame
        // still underneath would only ever produce more of the same "also
        // reached EOF" noise, never a new fact worth a separate diagnostic.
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

      // A leading-dot float like .5 is a number missing its integer part, so
      // L0003 (its own error, with a certain '0.5' fix) is more helpful than
      // L0001 ("unexpected character") or L0002 (a number run into letters).
      if (ch === '.' && isDigit(this.c.peek(1))) {
        const start = this.c.mark();
        this.c.advance(); // '.'
        this.consumeWhile(isDigit);
        return this.error('L0003', this.c.spanFrom(start));
      }

      const start = this.c.mark();
      this.c.advance();

      switch (ch) {
        case '+': return this.token('PLUS', start);
        case '-':
          // '->' opens a 'match' arm's result; a lone '-' is subtraction/negation.
          if (this.c.match('>')) return this.token('ARROW', start);
          return this.token('MINUS', start);
        case '*':
          if (this.c.match('*')) return this.token('STAR_STAR', start);
          return this.token('STAR', start);
        case '/': return this.token('SLASH', start);
        case '=':
          if (this.c.match('=')) return this.token('EQ_EQ', start);
          // '=>' introduces a function's single-expression body ('fn(x): Int => e');
          // a lone '=' is a slot declaration/update.
          if (this.c.match('>')) return this.token('FAT_ARROW', start);
          return this.token('EQUALS', start);
        case '!':
          // '!=' is inequality; a bare '!' is the async-call mark 'f!(id)' that
          // prepares a Task (§2/§8). Negation is the word 'not' (§5), never '!'.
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
          // '..' is the range operator ('0..n'); a lone '.' is member access.
          // A number never reaches here with a following digit (readNumber
          // consumes '.5' as its fractional part), so '..' can't split a float.
          if (this.c.match('.')) return this.token('DOTDOT', start);
          return this.token('DOT', start);
        case ':': return this.token('COLON', start);
        case ',': return this.token('COMMA', start);
        case ';': return this.token('SEMICOLON', start);
        case '(': return this.token('LPAREN', start);
        case ')': return this.token('RPAREN', start);
        case '{': {
          // Braces inside a '${ }' hole (an 'if' body, a block, …) nest one
          // level deeper than the hole itself, so the depth counter tracks
          // them — only the '}' back at depth 0 closes the hole (see '}' below).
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
            // This '}' closes the hole itself, not a nested block — swallow it
            // (same as the closing '"' is swallowed) and resume chunk-scanning
            // the string frame now back on top, without emitting a token for it.
            this.modeStack.pop();
            continue;
          }
          return this.token('RBRACE', start);
        }
        case '[': return this.token('LBRACKET', start);
        case ']': return this.token('RBRACKET', start);
        case '?':
          // '??' is the Optional default operator ('a ?? b', §9); a lone '?' is
          // the Optional<T> type suffix ('String?', §4).
          if (this.c.match('?')) return this.token('QUESTION_QUESTION', start);
          return this.token('QUESTION', start);
        case '|': return this.token('PIPE', start);
        default: return this.error('L0001', this.c.spanFrom(start));
      }
    }
  }

  public tokenize(): LexResult {
    const tokens: Token[] = [];
    // Each token's raw `text` is the source between where the previous token
    // ended and where this one ends. The cursor only ever moves forward, so
    // these slices tile the source with no gaps or overlaps — concatenating
    // every `text` reproduces the input exactly, whatever the tokens' own spans
    // look like (an error's span may point back at an earlier opener, for
    // instance, but its `text` still only claims the characters it consumed).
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
